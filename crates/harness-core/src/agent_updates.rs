//! Agent updates (ADR 0007 addendum): periodic checks of the ACP Registry, the update jobs and
//! their states, announced as `AppEvent::AgentUpdatesChanged`. One job at a time; a job waits
//! while a Session of its Agent works, unless asked to install now.

use parking_lot::Mutex;
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::sync::{Arc, Weak};
use std::time::Duration;

use tokio::sync::Notify;

use crate::agents::{InstallStep, newer, same_minor};
use crate::api::{AgentInfo, AgentSource, AgentUpdate, AgentUpdateState, AgentUpdates, AppEvent, AutoInstall, CheckEvery, UpdateNotify};
use crate::session::Shared;

/// The first periodic check after start.
pub const FIRST_CHECK: Duration = Duration::from_secs(20);
/// A failed periodic check is tried again after this long.
const RETRY: Duration = Duration::from_secs(15 * 60);
/// Default for `Options::agent_update_poll`: how often a waiting update looks at its Sessions.
pub const WAIT_POLL: Duration = Duration::from_secs(15);

pub struct AgentUpdater {
    state: Mutex<State>,
    /// Wakes `run` (a prefs change, shutdown).
    wake: Arc<Notify>,
    /// Wakes a waiting job ("install now").
    job_wake: Notify,
    check_lock: tokio::sync::Mutex<()>,
    poll: Duration,
}

#[derive(Default)]
struct State {
    checking: bool,
    error: Option<String>,
    /// By Agent id: queued, running and finished (until the next check) jobs.
    jobs: BTreeMap<String, Job>,
    queue: VecDeque<String>,
    /// A worker task takes jobs from `queue`.
    worker: bool,
    /// What the last announce named, so the same updates are not announced again.
    announced: BTreeSet<(String, String)>,
    /// Agent id -> (version, why) of the last failed update this run.
    failed_why: BTreeMap<String, (String, String)>,
}

struct Job {
    from: String,
    to: String,
    state: AgentUpdateState,
    now: bool,
}

impl Job {
    fn finished(&self) -> bool {
        matches!(self.state, AgentUpdateState::Updated | AgentUpdateState::Failed { .. })
    }
}

impl AgentUpdater {
    pub fn new(poll: Duration) -> Self {
        Self { state: Default::default(), wake: Default::default(), job_wake: Notify::new(), check_lock: Default::default(), poll }
    }

    /// Wakes the periodic loop so it re-reads the prefs (or sees the Harness closing).
    pub fn wake(&self) {
        self.wake.notify_one();
    }

    /// Updates as known now, from the cached registry.
    pub fn snapshot(&self, shared: &Shared) -> AgentUpdates {
        let settings = shared.agent_prefs.settings();
        let st = shared.agent_prefs.state();
        let entries = shared.agents.cached_entries().unwrap_or_default();
        let s = self.state.lock();
        let mut updates = vec![];
        for a in shared.agents.list() {
            let AgentSource::Registry { registry_id } = &a.source else { continue };
            let Some(cur) = a.version.clone() else { continue };
            let entry = entries.iter().find(|e| e.id == *registry_id);
            // A finished job shows until the registry has something newer for it.
            let job = s.jobs.get(&a.id).filter(|j| match (&j.state, entry) {
                (AgentUpdateState::Updated, Some(e)) => !newer(&e.version, &cur),
                (AgentUpdateState::Failed { .. }, Some(e)) => e.version == j.to,
                _ => true,
            });
            let (current, latest, state) = if let Some(job) = job {
                (job.from.clone(), job.to.clone(), job.state.clone())
            } else if let Some(e) = entry.filter(|e| newer(&e.version, &cur)) {
                let state = if st.failed.get(&a.id) == Some(&e.version) {
                    AgentUpdateState::Failed { error: failed_why(&s, &a, &e.version) }
                } else {
                    AgentUpdateState::Available
                };
                (cur, e.version.clone(), state)
            } else {
                continue;
            };
            updates.push(AgentUpdate {
                website: entry.and_then(|e| e.website.clone().or_else(|| e.repository.clone())),
                patch: same_minor(&latest, &current),
                held: a.install.held,
                skipped: settings.agents.get(&a.id).is_some_and(|p| p.skipped_versions.contains(&latest)),
                later: st.later.get(&a.id) == Some(&latest),
                agent_id: a.id,
                name: a.name,
                icon: a.icon,
                current,
                latest,
                state,
            });
        }
        AgentUpdates {
            prefs: settings.updates,
            checked_ms: st.checked_ms,
            checking: s.checking,
            error: s.error.clone(),
            updates,
            skipped: shared.agent_prefs.skipped(),
        }
    }

    fn emit(&self, shared: &Shared, announce: Option<UpdateNotify>) -> AgentUpdates {
        let updates = self.snapshot(shared);
        shared.app_events.emit(AppEvent::AgentUpdatesChanged { updates: updates.clone(), announce });
        updates
    }

    /// Emits the current state (after a saved choice) and returns it.
    pub fn changed(&self, shared: &Shared) -> AgentUpdates {
        self.emit(shared, None)
    }

    /// Refreshes the registry and compares. A failed download is reported in `error`, not as an
    /// error. Queues the updates set to install on their own.
    pub async fn check(&self, shared: &Arc<Shared>) -> AgentUpdates {
        let _checking = self.check_lock.lock().await;
        self.state.lock().checking = true;
        self.emit(shared, None);
        let result = shared.agents.registry(true).await;
        {
            let mut s = self.state.lock();
            s.checking = false;
            s.error = result.as_ref().err().map(|e| format!("{e:#}"));
            if result.is_ok() {
                s.jobs.retain(|_, j| !j.finished());
            }
        }
        if result.is_err() {
            return self.emit(shared, None);
        }
        if let Err(e) = shared.agent_prefs.edit_state(|st| st.checked_ms = Some(crate::log::now_ms())) {
            tracing::warn!("saving the agent update check time: {e:#}");
        }
        let updates = self.snapshot(shared);
        let announce = {
            let fresh: BTreeSet<(String, String)> = updates.updates.iter().filter(|u| is_fresh(u)).map(|u| (u.agent_id.clone(), u.latest.clone())).collect();
            let mut s = self.state.lock();
            let new = !fresh.is_subset(&s.announced);
            s.announced = fresh;
            new.then_some(updates.prefs.notify)
        };
        shared.app_events.emit(AppEvent::AgentUpdatesChanged { updates: updates.clone(), announce });
        let auto: Vec<String> = updates
            .updates
            .iter()
            .filter(|u| u.state == AgentUpdateState::Available && !u.held && !u.skipped)
            .filter(|u| match updates.prefs.auto_install {
                AutoInstall::Off => false,
                AutoInstall::Patch => u.patch,
                AutoInstall::All => true,
            })
            .map(|u| u.agent_id.clone())
            .collect();
        if auto.is_empty() { updates } else { self.enqueue(shared, &auto, false) }
    }

    /// Queues updates of `ids` (held ones and ones without an update are left out); with `now`, a
    /// queued one stops waiting for its Sessions.
    pub fn enqueue(&self, shared: &Arc<Shared>, ids: &[String], now: bool) -> AgentUpdates {
        let known = self.snapshot(shared);
        let host = shared.host().ok();
        {
            let mut s = self.state.lock();
            for id in ids {
                if let Some(job) = s.jobs.get_mut(id)
                    && !job.finished()
                {
                    job.now |= now;
                    continue;
                }
                let Some(u) = known.updates.iter().find(|u| u.agent_id == *id) else { continue };
                if u.held || u.state == AgentUpdateState::Updated {
                    continue;
                }
                let sessions = if now { 0 } else { host.as_ref().map_or(0, |h| h.working_sessions(id)) };
                s.jobs.insert(id.clone(), Job { from: u.current.clone(), to: u.latest.clone(), state: AgentUpdateState::Waiting { sessions }, now });
                s.queue.push_back(id.clone());
            }
            if !s.queue.is_empty() && !s.worker {
                s.worker = true;
                let shared = shared.clone();
                drop(tokio::spawn(async move { shared.updates.work(&shared).await }));
            }
        }
        self.job_wake.notify_one();
        self.emit(shared, None)
    }

    /// Runs queued jobs one at a time until the queue is empty. Each round takes the first job that
    /// may run (asked `now`, or no Session of its Agent works); the others wait, so a waiting job
    /// never holds up the ones behind it. A job of an Agent held since it was queued is dropped.
    async fn work(&self, shared: &Arc<Shared>) {
        loop {
            let queued: Vec<(String, bool)> = {
                let mut s = self.state.lock();
                if shared.closing.load(std::sync::atomic::Ordering::SeqCst) || s.queue.is_empty() {
                    s.worker = false;
                    return;
                }
                s.queue.iter().map(|id| (id.clone(), s.jobs.get(id).is_none_or(|j| j.now))).collect()
            };
            let host = shared.host().ok();
            let (mut next, mut waiting, mut held) = (None, vec![], vec![]);
            for (id, now) in queued {
                if shared.agents.get(&id).is_some_and(|a| a.install.held) {
                    held.push(id);
                    continue;
                }
                let sessions = if now { 0 } else { host.as_ref().map_or(0, |h| h.working_sessions(&id)) };
                if sessions == 0 {
                    next = Some(id);
                    break;
                }
                waiting.push((id, sessions));
            }
            let mut changed = false;
            {
                let mut s = self.state.lock();
                s.queue.retain(|q| !held.contains(q) && next.as_ref() != Some(q));
                for id in &held {
                    changed |= s.jobs.remove(id).is_some();
                }
            }
            for (id, sessions) in waiting {
                changed |= self.set(&id, AgentUpdateState::Waiting { sessions });
            }
            if changed {
                self.emit(shared, None);
            }
            let Some(id) = next else {
                tokio::select! {
                    () = tokio::time::sleep(self.poll) => {}
                    () = self.job_wake.notified() => {}
                }
                continue;
            };
            let Some(agent) = shared.agents.get(&id) else {
                self.state.lock().jobs.remove(&id);
                continue;
            };
            let AgentSource::Registry { registry_id } = agent.source.clone() else { continue };
            let _ = self.install(shared, &registry_id, false).await;
            shared.app_events.emit(AppEvent::AgentsChanged);
        }
    }

    /// Sets a job's state; `false` when there is no such job or nothing changed.
    fn set(&self, id: &str, state: AgentUpdateState) -> bool {
        let mut s = self.state.lock();
        match s.jobs.get_mut(id) {
            Some(j) if j.state != state => {
                j.state = state;
                true
            }
            _ => false,
        }
    }

    /// Installs (or updates) `registry_id`. An update of an installed Agent reports its steps as
    /// that Agent's update state, ends `Updated` or `Failed`, and a failure is not tried again on
    /// its own.
    pub async fn install(&self, shared: &Arc<Shared>, registry_id: &str, allow_unverified: bool) -> anyhow::Result<AgentInfo> {
        let current = shared.agents.list().into_iter().find(|a| matches!(&a.source, AgentSource::Registry { registry_id: r } if r == registry_id));
        let latest = shared.agents.cached_entries().and_then(|e| e.into_iter().find(|e| e.id == registry_id)).map(|e| e.version);
        let tracked = match (&current, latest) {
            // A held Agent is refused below; that is not a failed update.
            (Some(a), Some(latest))
                if !a.install.held
                    && let Some(from) = a.version.clone() =>
            {
                let mut s = self.state.lock();
                let now = s.jobs.get(&a.id).is_some_and(|j| j.now && !j.finished());
                let state = AgentUpdateState::Downloading { percent: None };
                s.jobs.insert(a.id.clone(), Job { from, to: latest, state, now });
                Some(a.id.clone())
            }
            _ => None,
        };
        let Some(id) = tracked else { return shared.agents.install(registry_id, allow_unverified).await };
        self.emit(shared, None);
        let on_step = {
            let (shared, id) = (Arc::downgrade(shared), id.clone());
            Arc::new(move |step: InstallStep| {
                let Some(shared) = shared.upgrade() else { return };
                let state = match step {
                    InstallStep::Download { percent } => AgentUpdateState::Downloading { percent },
                    InstallStep::Check => AgentUpdateState::Checking,
                };
                if shared.updates.set(&id, state) {
                    shared.updates.emit(&shared, None);
                }
            })
        };
        let result = shared.agents.install_with(registry_id, allow_unverified, on_step).await;
        let to = self.state.lock().jobs.get(&id).map(|j| j.to.clone()).unwrap_or_default();
        match &result {
            Ok(agent) => {
                let mut s = self.state.lock();
                if let Some(j) = s.jobs.get_mut(&id) {
                    j.to = agent.version.clone().unwrap_or(to);
                    j.state = AgentUpdateState::Updated;
                    if j.to == j.from {
                        s.jobs.remove(&id);
                    }
                }
                s.failed_why.remove(&id);
                drop(s);
                if let Err(e) = shared.agent_prefs.edit_state(|st| {
                    st.failed.remove(&id);
                }) {
                    tracing::warn!("saving the agent update state: {e:#}");
                }
            }
            // A hold set while the update ran: the Agent stays where it is, and the update shows
            // again (held) instead of as failed.
            Err(e) if crate::error::code_of(e) == Some(crate::api::ErrorCode::Conflict) && shared.agents.get(&id).is_some_and(|a| a.install.held) => {
                self.state.lock().jobs.remove(&id);
            }
            // Stopped by quit: not a failure, so the next run may update again.
            Err(_) if shared.closing.load(std::sync::atomic::Ordering::SeqCst) => {}
            Err(e) => {
                let error = format!("{e:#}");
                {
                    let mut s = self.state.lock();
                    s.failed_why.insert(id.clone(), (to.clone(), error.clone()));
                    if let Some(j) = s.jobs.get_mut(&id) {
                        j.state = AgentUpdateState::Failed { error };
                    }
                }
                if let Err(e) = shared.agent_prefs.edit_state(|st| {
                    st.failed.insert(id.clone(), to);
                }) {
                    tracing::warn!("saving the agent update state: {e:#}");
                }
            }
        }
        self.emit(shared, None);
        result
    }
}

/// Announced and counted for the gear dot: an available update the user did not hold, skip or put off.
fn is_fresh(u: &AgentUpdate) -> bool {
    u.state == AgentUpdateState::Available && !u.held && !u.skipped && !u.later
}

/// Why the update of `a` to `version` failed: from this run, else its refused conformance check.
fn failed_why(s: &State, a: &AgentInfo, version: &str) -> String {
    if let Some((v, why)) = s.failed_why.get(&a.id)
        && v == version
    {
        return why.clone();
    }
    a.install
        .check
        .as_ref()
        .filter(|c| !c.passed && c.version.as_deref() == Some(version))
        .and_then(|c| c.error.clone())
        .unwrap_or_else(|| format!("The update to v{version} failed."))
}

fn interval(every: CheckEvery) -> Option<Duration> {
    match every {
        CheckEvery::Hourly => Some(Duration::from_secs(3600)),
        CheckEvery::Every6h => Some(Duration::from_secs(6 * 3600)),
        CheckEvery::Daily => Some(Duration::from_secs(24 * 3600)),
        CheckEvery::Manual => None,
    }
}

/// Checks for Agent updates in the background: the first time `FIRST_CHECK` after start (or
/// later, when the last check is recent), then every `check_every`; never with `manual`. A prefs
/// change wakes it. Ends when the Harness closes or is gone. The app runs it; tests use
/// `CheckAgentUpdates`.
pub async fn run(host: Weak<crate::host::Harness>) {
    let first = tokio::time::Instant::now() + FIRST_CHECK;
    let mut last_try: Option<tokio::time::Instant> = None;
    loop {
        let Some(shared) = host.upgrade().map(|h| h.shared().clone()) else { return };
        if shared.closing.load(std::sync::atomic::Ordering::SeqCst) {
            return;
        }
        let due = interval(shared.agent_prefs.update_prefs().check_every).map(|every| {
            let since = shared.agent_prefs.state().checked_ms.map_or(every, |c| Duration::from_millis(crate::log::now_ms().saturating_sub(c).max(0) as u64));
            let mut due = (tokio::time::Instant::now() + every.saturating_sub(since)).max(first);
            if let Some(t) = last_try {
                due = due.max(t + RETRY);
            }
            due
        });
        if due.is_some_and(|d| d <= tokio::time::Instant::now()) {
            last_try = Some(tokio::time::Instant::now());
            shared.updates.check(&shared).await;
            continue;
        }
        let wake = shared.updates.wake.clone();
        drop(shared);
        match due {
            Some(d) => tokio::select! {
                () = tokio::time::sleep_until(d) => {}
                () = wake.notified() => {}
            },
            None => wake.notified().await,
        }
    }
}
