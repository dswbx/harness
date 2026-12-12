//! Agent process lifecycle: the per-Session slot, spawn, watchdog, exit and shutdown.

use parking_lot::Mutex;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

use agent_client_protocol::schema::ProtocolVersion;
use agent_client_protocol::schema::v1 as acp;
use agent_client_protocol::{AcpAgent, Agent, Client, ConnectionTo, LineDirection, Responder};
use serde_json::Value;
use tokio::sync::{Mutex as AsyncMutex, oneshot};

use super::normalize::on_update;
use super::permission::{on_permission, remembered_rule};
use super::thread_of;
use crate::api::{EventKind, PermissionOption, ProcessState, Resolver, SessionStatus, ThreadId};
use crate::session::Session;

/// Agent stderr lines kept for error reports.
pub(super) const STDERR_TAIL: usize = 30;

pub(crate) fn with_tail(message: String, tail: &Mutex<std::collections::VecDeque<String>>) -> String {
    let t = tail.lock();
    if t.is_empty() { message } else { format!("{message}\n\nAgent output (stderr):\n{}", t.iter().cloned().collect::<Vec<_>>().join("\n")) }
}

/// Distinguishes Agent processes of one Session, so a late exit never clears its successor.
pub(super) static GENERATION: AtomicU64 = AtomicU64::new(1);

#[derive(Default)]
pub struct AgentSlot {
    /// Serializes connection startup.
    pub(super) start: AsyncMutex<()>,
    /// Serializes Agent Session setup (warm-up racing the first prompt must not open two).
    pub(super) setup: AsyncMutex<()>,
    pub(super) state: Mutex<SlotState>,
}

#[derive(Default)]
pub(super) struct SlotState {
    pub(super) conn: Option<Arc<AgentConn>>,
    /// Turns in flight, per Thread.
    pub(super) turns: HashMap<ThreadId, usize>,
    /// Prompts still starting the Agent or its Agent Session: not a Turn yet, but not idle either.
    pub(super) preparing: usize,
    /// Threads with a Cancel in flight: a permission request from the Agent meanwhile is answered
    /// "cancelled", and the Turn that ends is not reported as an error.
    pub(super) cancelling: std::collections::HashSet<ThreadId>,
    pub(super) pending: HashMap<String, Pending>,
    /// Latest known state of each tool call (merged updates), since permission requests may
    /// carry only an id and a title.
    pub(super) tool_calls: HashMap<String, Value>,
    /// The Agent's legacy session modes (id -> name) from its last `session/new` or `load`, to
    /// name the `ModeChanged` events that carry only an id.
    pub(super) mode_names: HashMap<String, String>,
    /// What each tool call's Events already carried of its facts (see `tool_facts::fill_detail`).
    pub(super) tool_sent: HashMap<String, crate::tool_facts::Sent>,
    pub(super) last_active: Option<Instant>,
    /// Turns started and not yet ended in the log (a Turn stops counting in `turns` just before).
    pub(super) unlogged: usize,
    /// The newest Agent's connection task, from the moment it starts: dropping it kills the process group.
    pub(super) task: Option<tokio::task::AbortHandle>,
    /// Auth methods from the last `initialize` (raw ACP JSON).
    pub(super) auth_methods: Vec<Value>,
}

/// How to run a terminal auth method: the Agent's launch spec plus `args` and `env`.
pub struct TerminalAuth {
    pub agent: crate::api::AgentInfo,
    pub args: Vec<String>,
    pub env: HashMap<String, String>,
    pub name: String,
}

pub(super) struct Preparing<'a>(&'a AgentSlot);

impl Drop for Preparing<'_> {
    fn drop(&mut self) {
        let mut s = self.0.state.lock();
        s.preparing = s.preparing.saturating_sub(1);
        s.last_active = Some(Instant::now());
    }
}

pub(super) struct Pending {
    pub(super) thread: Option<ThreadId>,
    pub(super) responder: Answer,
    pub(super) options: Vec<PermissionOption>,
    pub(super) facts: crate::permissions::ToolFacts,
}

/// Who waits for a permission answer: the Agent (ACP request) or the Harness itself (a Harness
/// MCP tool call). `None` means cancelled.
pub(super) enum Answer {
    Acp(Responder<acp::RequestPermissionResponse>),
    Local(oneshot::Sender<Option<String>>),
}

impl Answer {
    pub(super) fn send(self, option_id: Option<String>) -> anyhow::Result<()> {
        match self {
            Answer::Acp(r) => {
                let outcome = match option_id {
                    Some(id) => acp::RequestPermissionOutcome::Selected(acp::SelectedPermissionOutcome::new(id)),
                    None => acp::RequestPermissionOutcome::Cancelled,
                };
                r.respond(acp::RequestPermissionResponse::new(outcome))?;
            }
            Answer::Local(tx) => {
                let _ = tx.send(option_id);
            }
        }
        Ok(())
    }
}

pub(super) struct AgentConn {
    pub(super) generation: u64,
    pub(super) cx: ConnectionTo<Agent>,
    pub(super) init: acp::InitializeResponse,
    /// Agent Session per Thread.
    pub(super) acp_sessions: Mutex<HashMap<ThreadId, acp::SessionId>>,
    /// The Agent Sessions whose `session/load` is replaying history right now.
    pub(super) replaying: Arc<Replaying>,
    /// Drop notifications for Agent Sessions not yet mapped to a Thread while `session/fork` runs
    /// (a fork may replay the source's history under its new id).
    pub(super) forking: Arc<AtomicBool>,
    /// Why the Harness stopped the process, when it did so on purpose.
    pub(super) stop_reason: Arc<Mutex<Option<String>>>,
    pub(super) shutdown: Mutex<Option<oneshot::Sender<()>>>,
    /// The version and settings it was started with.
    pub(super) stamp: LaunchStamp,
}

/// Agent Sessions whose `session/load` is replaying history. Their notifications are dropped: the
/// Session Log already has that history. Every other Agent Session of the connection keeps
/// streaming (another Thread may be mid-Turn).
#[derive(Default)]
pub(super) struct Replaying(Mutex<HashSet<String>>);

impl Replaying {
    /// Drops `id`'s notifications until the guard is dropped.
    pub(super) fn start(self: &Arc<Self>, id: &acp::SessionId) -> ReplayGuard {
        let id = id.to_string();
        self.0.lock().insert(id.clone());
        ReplayGuard(self.clone(), id)
    }

    pub(super) fn has(&self, id: &acp::SessionId) -> bool {
        self.0.lock().contains(&id.to_string())
    }
}

pub(super) struct ReplayGuard(Arc<Replaying>, String);

impl Drop for ReplayGuard {
    fn drop(&mut self) {
        self.0.0.lock().remove(&self.1);
    }
}

impl AgentSlot {
    pub fn status(&self) -> SessionStatus {
        Self::status_of(&self.state.lock())
    }

    /// Whether a Turn of `thread` is in flight.
    pub fn thread_working(&self, thread: &ThreadId) -> bool {
        self.state.lock().turns.get(thread).is_some_and(|n| *n > 0)
    }

    pub(super) fn status_of(s: &SlotState) -> SessionStatus {
        if !s.pending.is_empty() {
            SessionStatus::NeedsAttention
        } else if s.turns.values().any(|n| *n > 0) {
            SessionStatus::Working
        } else {
            SessionStatus::Idle
        }
    }

    /// Applies `f` to the slot state and logs the Session status if it changed.
    pub(super) fn update(&self, session: &Session, f: impl FnOnce(&mut SlotState)) {
        let (before, after) = {
            let mut s = self.state.lock();
            let before = Self::status_of(&s);
            f(&mut s);
            s.last_active = Some(Instant::now());
            (before, Self::status_of(&s))
        };
        if before != after {
            session.set_status(after);
        }
    }

    /// Registers a pending permission request, then runs `announce` (logs the request), then logs
    /// the status change. Registered first so whoever sees the request can answer it at once;
    /// the status follows the request in the log.
    pub(super) fn add_pending(&self, session: &Session, request_id: String, pending: Pending, announce: impl FnOnce()) {
        let before = {
            let mut s = self.state.lock();
            let before = Self::status_of(&s);
            s.pending.insert(request_id, pending);
            s.last_active = Some(Instant::now());
            before
        };
        announce();
        let after = self.status();
        if before != after {
            session.set_status(after);
        }
    }

    /// Drops a pending request that will not be asked after all.
    pub(super) fn remove_pending(&self, session: &Session, request_id: &str) {
        self.update(session, |s| {
            s.pending.remove(request_id);
        });
    }

    pub(super) fn cancelling(&self, thread: &ThreadId) -> bool {
        self.state.lock().cancelling.contains(thread)
    }

    /// Marks `thread` as cancelling when a Turn of it is in flight, and says whether it did. One
    /// lock for the look and the mark: a Turn that ends in between must not leave the mark behind
    /// (it would cancel the next Turn's permission requests).
    fn mark_cancelling(&self, thread: &ThreadId) -> bool {
        let mut s = self.state.lock();
        let in_turn = s.turns.get(thread).is_some_and(|n| *n > 0);
        if in_turn {
            s.cancelling.insert(thread.clone());
        }
        in_turn
    }

    pub(super) fn conn(&self) -> Option<Arc<AgentConn>> {
        self.state.lock().conn.clone()
    }

    /// The version and settings the running Agent process started with; `None` when none runs.
    pub(crate) fn stamp(&self) -> Option<LaunchStamp> {
        self.conn().map(|c| c.stamp.clone())
    }

    pub async fn cancel(&self, session: &Arc<Session>, thread: &ThreadId) -> anyhow::Result<()> {
        let Some(conn) = self.conn() else { return Ok(()) };
        let id = conn.acp_sessions.lock().get(thread).cloned();
        if let Some(id) = id {
            conn.cx.send_notification(acp::CancelNotification::new(id))?;
        }
        if self.mark_cancelling(thread) {
            // ACP wants the Agent to answer the prompt with `cancelled`. One that never does would
            // leave the Turn running forever, so after a grace period its process is stopped (the
            // next prompt restarts it and resumes the Agent Session).
            let (weak, thread, conn, grace) = (Arc::downgrade(session), thread.clone(), conn.clone(), session.shared().cancel_grace);
            tokio::spawn(async move {
                tokio::time::sleep(grace).await;
                let Some(session) = weak.upgrade() else { return };
                let stuck = {
                    let s = session.agent_slot().state.lock();
                    s.conn.as_ref().is_some_and(|c| c.generation == conn.generation) && s.cancelling.contains(&thread)
                };
                if stuck {
                    conn.stop("the Agent did not end the cancelled Turn");
                }
            });
        }
        // Pending permission requests of the Thread must be answered "cancelled" per ACP.
        let mut cancelled = Vec::new();
        self.update(session, |s| {
            let ids: Vec<String> = s.pending.iter().filter(|(_, p)| p.thread.as_ref() == Some(thread)).map(|(id, _)| id.clone()).collect();
            for id in ids {
                if let Some(p) = s.pending.remove(&id) {
                    cancelled.push((id, p));
                }
            }
        });
        let answers: Vec<_> = cancelled
            .into_iter()
            .map(|(request_id, p)| {
                session.log().append_or_report(p.thread, EventKind::PermissionResolved { request_id, option_id: None, by: Resolver::Cancelled, rule_id: None });
                p.responder
            })
            .collect();
        // The Agent hears "cancelled" only once the resolutions are durable.
        session.sync_log().await;
        for responder in answers {
            let _ = responder.send(None);
        }
        Ok(())
    }

    pub async fn resolve_permission(&self, session: &Arc<Session>, request_id: &str, option_id: Option<String>, global: bool) -> anyhow::Result<()> {
        // First answer wins: later answers find nothing pending.
        let mut pending = None;
        self.update(session, |s| pending = s.pending.remove(request_id));
        let Some(pending) = pending else {
            return Err(crate::error::not_found(format!("permission request {request_id} is not pending")));
        };
        // The answer reaches the Agent whatever the disk does: a log that cannot be written is
        // reported (the Session shows it), never a reason to leave the Agent waiting.
        session.log().append_or_report(
            pending.thread.clone(),
            EventKind::PermissionResolved {
                request_id: request_id.to_owned(),
                option_id: option_id.clone(),
                by: if option_id.is_some() { Resolver::View } else { Resolver::Cancelled },
                rule_id: None,
            },
        );
        let kind = pending.options.iter().find(|o| Some(&o.option_id) == option_id.as_ref()).map(|o| o.kind.as_str());
        let rule_added = remembered_rule(session, kind, &pending.facts, global).map(|rule| {
            let rule = session.policy().add(rule)?;
            session.log().append_or_report(None, EventKind::PermissionRuleAdded { rule });
            anyhow::Ok(())
        });
        session.sync_log().await;
        // Answer last so the Agent's follow-up lands after the resolution in the log.
        pending.responder.send(option_id)?;
        rule_added.transpose()?;
        Ok(())
    }

    /// Marks a prompt as starting until the returned guard drops, so the idle watchdog never stops
    /// an Agent that a prompt is still starting or resuming (that can take longer than the idle
    /// timeout).
    pub(super) fn preparing(&self) -> Preparing<'_> {
        let mut s = self.state.lock();
        s.preparing += 1;
        s.last_active = Some(Instant::now());
        Preparing(self)
    }

    /// Stops the process of `generation` if it has been idle long enough. Returns `false` once
    /// that process is gone, ending its watchdog.
    pub(super) fn stop_if_idle(&self, session: &Session, generation: u64) -> bool {
        let conn = {
            let s = self.state.lock();
            let Some(conn) = s.conn.as_ref().filter(|c| c.generation == generation) else { return false };
            let idle = s.pending.is_empty()
                && s.preparing == 0
                && s.turns.values().all(|n| *n == 0)
                && s.last_active.is_none_or(|t| t.elapsed() >= session.idle_timeout());
            if !idle || session.log().subscriber_count() > 0 {
                return true;
            }
            conn.clone()
        };
        conn.stop("idle");
        false
    }
}

impl AgentSlot {
    pub async fn authenticate(&self, session: &Session, method_id: String) -> anyhow::Result<()> {
        let conn = self.conn().ok_or_else(|| crate::error::agent_unavailable("the Agent is not running; send a message first"))?;
        conn.cx.send_request(acp::AuthenticateRequest::new(method_id.clone())).block_task().await?;
        session.log().append(None, EventKind::AgentUpdate { update: serde_json::json!({ "harness": "authenticated", "methodId": method_id }) })?;
        Ok(())
    }

    /// The launch spec plus the extra args and env of a terminal auth method, and its name.
    pub fn terminal_auth(&self, session: &Session, method_id: &str) -> anyhow::Result<TerminalAuth> {
        let state = self.state.lock();
        let m = state
            .auth_methods
            .iter()
            .find(|m| m.get("id").and_then(Value::as_str) == Some(method_id))
            .ok_or_else(|| anyhow::anyhow!("unknown auth method {method_id}"))?;
        anyhow::ensure!(m.get("type").and_then(Value::as_str) == Some("terminal"), "{method_id} is not a terminal auth method");
        let args = serde_json::from_value(m.get("args").cloned().unwrap_or(Value::Null)).unwrap_or_default();
        let env = serde_json::from_value(m.get("env").cloned().unwrap_or(Value::Null)).unwrap_or_default();
        let name = m.get("name").and_then(Value::as_str).unwrap_or(method_id).to_owned();
        let meta = session.meta();
        Ok(TerminalAuth { agent: session.agents().get(&meta.agent.id).unwrap_or(meta.agent), args, env, name })
    }

    /// Stops the Agent process, if running, and waits (at most 5 s) until it is gone, so the next
    /// prompt starts a fresh one (e.g. to read new credentials after a sign-in).
    pub async fn restart(&self, reason: &str) {
        self.shutdown(reason);
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        while self.conn().is_some() && tokio::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    /// Stops the Agent process, if running (e.g. on archive). The next prompt starts it again.
    pub fn shutdown(&self, reason: &str) {
        if let Some(conn) = self.conn() {
            conn.stop(reason);
        }
    }

    /// Harness shutdown: stops the Agent process like `shutdown`, and waits until it is gone and
    /// every Turn that was running has ended in the log. Those Turns end as `cancelled`, the same
    /// way a Cancel the Agent never answered does. Gives up after `grace`, then drops the
    /// connection task, which kills the process group. Reads only the slot, never the log.
    pub(crate) async fn close(&self, reason: &str, grace: Duration) {
        let deadline = tokio::time::Instant::now() + grace;
        // A start in flight holds `start`; after it nothing new starts (`Shared::closing`).
        if tokio::time::timeout_at(deadline, self.start.lock()).await.is_err() {
            // Still waiting for the Agent's `initialize`: dropping its task kills the process.
            self.abort_task();
        }
        let conn = {
            let mut s = self.state.lock();
            let working: Vec<ThreadId> = s.turns.iter().filter(|(_, n)| **n > 0).map(|(t, _)| t.clone()).collect();
            s.cancelling.extend(working);
            s.conn.clone()
        };
        if let Some(conn) = conn {
            conn.stop(reason);
        }
        let ended = || {
            let s = self.state.lock();
            s.conn.is_none() && s.preparing == 0 && s.unlogged == 0 && s.turns.values().all(|n| *n == 0)
        };
        while !ended() && tokio::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        if !ended() {
            self.abort_task();
        }
    }

    fn abort_task(&self) {
        if let Some(task) = self.state.lock().task.take() {
            task.abort();
        }
    }
}

impl AgentConn {
    pub(super) fn stop(&self, reason: &str) {
        *self.stop_reason.lock() = Some(reason.to_owned());
        if let Some(tx) = self.shutdown.lock().take() {
            let _ = tx.send(());
        }
    }
}

pub(super) async fn ensure_conn(session: &Arc<Session>) -> anyhow::Result<Arc<AgentConn>> {
    let slot = session.agent_slot();
    let _guard = slot.start.lock().await;
    if session.shared().closing.load(Ordering::SeqCst) {
        return Err(crate::error::unavailable("the Harness is shutting down"));
    }
    if let Some(conn) = slot.conn() {
        return Ok(conn);
    }
    // No Agent for a Session whose log cannot record what it does.
    session.log().writable()?;
    let conn = spawn_agent(session.clone()).await?;
    slot.update(session, |s| s.conn = Some(conn.clone()));
    spawn_watchdog(Arc::downgrade(session), conn.generation);
    Ok(conn)
}

/// Stops the Agent process once it is idle and no View is open (see `Shared::idle_timeout`).
pub(super) fn spawn_watchdog(session: Weak<Session>, generation: u64) {
    tokio::spawn(async move {
        loop {
            let tick = match session.upgrade() {
                Some(s) => (s.idle_timeout() / 4).clamp(Duration::from_millis(50), Duration::from_secs(30)),
                None => return,
            };
            tokio::time::sleep(tick).await;
            let Some(s) = session.upgrade() else { return };
            if !s.agent_slot().stop_if_idle(&s, generation) {
                return;
            }
        }
    });
}

/// How to start an Agent process: `/usr/bin/env` with `-u` for each leaked host var, then the
/// program and its args. Values are set on the child process (`env`), never in argv, so `ps` does
/// not show them.
#[derive(Debug, Clone, PartialEq)]
pub struct Launch {
    /// Host vars stripped (`agent_quirks::stripped_env`), minus names set in `env`.
    pub unset: Vec<String>,
    pub env: BTreeMap<String, String>,
    pub program: String,
    pub args: Vec<String>,
}

impl Launch {
    /// The args for `/usr/bin/env`: `-u NAME` pairs, then the program and its args.
    pub fn env_args(&self) -> Vec<String> {
        let mut args: Vec<String> = self.unset.iter().flat_map(|k| ["-u".to_owned(), k.clone()]).collect();
        args.push(self.program.clone());
        args.extend(self.args.iter().cloned());
        args
    }

    /// The config that spawns it over ACP.
    pub(crate) fn acp_config(&self) -> agent_client_protocol::AcpAgentConfig {
        agent_client_protocol::AcpAgentConfig::new("/usr/bin/env").args(self.env_args()).envs(self.env.clone())
    }

    /// What tells this launch apart from another of the same Agent: its version and a digest of
    /// what it runs with (secret values are only in the hash).
    pub fn stamp(&self, version: Option<String>) -> LaunchStamp {
        use sha2::{Digest, Sha256};
        let mut h = Sha256::new();
        for part in std::iter::once(&self.program).chain(&self.args) {
            h.update(part.as_bytes());
            h.update([0]);
        }
        for (k, v) in &self.env {
            h.update(k.as_bytes());
            h.update([1]);
            h.update(v.as_bytes());
            h.update([0]);
        }
        LaunchStamp { version, digest: format!("{:x}", h.finalize()) }
    }
}

/// The version and settings an Agent process was started with, to tell when it is stale.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaunchStamp {
    pub version: Option<String>,
    pub digest: String,
}

/// Builds the launch of `spec`. Env precedence, later wins: `PATH` (managed toolchain first), quirk
/// env, the launch spec's env, the user's Agent layer, the account layer, the caller's overrides.
/// A name set in any layer is not stripped, so a value the user sets passes through.
pub fn launch(spec: &crate::api::AgentInfo, path: &str, layers: &crate::agent_prefs::Layers) -> Launch {
    launch_stripping(spec, path, layers, crate::agent_quirks::stripped_env())
}

fn launch_stripping(spec: &crate::api::AgentInfo, path: &str, layers: &crate::agent_prefs::Layers, stripped: Vec<String>) -> Launch {
    let mut env = BTreeMap::new();
    env.insert("PATH".to_owned(), path.to_owned());
    for (k, v) in crate::agent_quirks::extra_env() {
        env.insert(k.to_owned(), v.to_owned());
    }
    let user = layers.agent.iter().chain(&layers.account).chain(&layers.overrides);
    for (k, v) in spec.env.iter().chain(user.map(|(k, v)| (k, v))) {
        let merged = layers.merge_json.contains(k).then(|| env.get(k).and_then(|old| merge_json(old, v))).flatten();
        env.insert(k.clone(), merged.unwrap_or_else(|| v.clone()));
    }
    let unset = stripped.into_iter().filter(|k| !env.contains_key(k)).collect();
    Launch { unset, env, program: spec.command.clone(), args: spec.args.clone() }
}

/// `new` merged over `old` when both are JSON objects (keys of `new` win); `None` otherwise.
fn merge_json(old: &str, new: &str) -> Option<String> {
    let (Ok(serde_json::Value::Object(mut a)), Ok(serde_json::Value::Object(b))) = (serde_json::from_str(old), serde_json::from_str(new)) else {
        return None;
    };
    a.extend(b);
    Some(serde_json::Value::Object(a).to_string())
}

/// The launch a new process of `spec` on `account` would get now, with the user's settings (reads
/// the Keychain on the blocking pool). Errors when the account was removed.
pub(crate) async fn user_launch(
    shared: &Arc<crate::session::Shared>,
    spec: &crate::api::AgentInfo,
    account: Option<&str>,
    overrides: Vec<(String, String)>,
) -> anyhow::Result<(Launch, crate::agent_prefs::Layers)> {
    let (s, sp, acc) = (shared.clone(), spec.clone(), account.map(str::to_owned));
    let mut layers = tokio::task::spawn_blocking(move || s.agent_prefs.layers(&sp, acc.as_deref())).await??;
    for (k, _) in &overrides {
        layers.secrets.remove(k);
    }
    layers.overrides = overrides;
    Ok((launch(spec, &shared.agents.toolchain.path(), &layers), layers))
}

pub(super) async fn spawn_agent(session: Arc<Session>) -> anyhow::Result<Arc<AgentConn>> {
    let meta = session.meta();
    let log = |kind| {
        session.log().append_or_report(None, kind);
    };
    log(EventKind::AgentProcessState { state: ProcessState::Starting, message: None });

    // Last stderr lines, attached to startup and crash reports.
    let stderr: Arc<Mutex<std::collections::VecDeque<String>>> = Default::default();
    // The current install wins over the launch spec the Session was created with (updates).
    let spec = session.agents().get(&meta.agent.id).unwrap_or(meta.agent.clone());
    let (launch, _) = match user_launch(session.shared(), &spec, meta.account.as_deref(), Vec::new()).await {
        Ok(l) => l,
        Err(e) => {
            log(EventKind::AgentProcessState { state: ProcessState::Failed, message: Some(format!("{e:#}")) });
            return Err(e);
        }
    };
    let stamp = launch.stamp(spec.version.clone());
    // An update does not remove this version's files while the process runs.
    let in_use = spec.version.as_deref().map(|v| session.agents().use_version(&spec.id, v));
    let agent = AcpAgent::new(launch.acp_config()).with_debug({
        let tail = stderr.clone();
        move |line, dir| {
            if matches!(dir, LineDirection::Stderr) {
                tracing::debug!(target: "agent_stderr", "{line}");
                let mut t = tail.lock();
                if t.len() == STDERR_TAIL {
                    t.pop_front();
                }
                t.push_back(line.to_owned());
            }
        }
    });

    let generation = GENERATION.fetch_add(1, Ordering::SeqCst);
    let replaying = Arc::new(Replaying::default());
    let forking = Arc::new(AtomicBool::new(false));
    let stop_reason = Arc::new(Mutex::new(None::<String>));
    let (ready_tx, ready_rx) = oneshot::channel::<Result<(ConnectionTo<Agent>, acp::InitializeResponse), String>>();
    let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();

    let s_notify = session.clone();
    let s_perm = session.clone();
    let s_exit = session.clone();
    let replaying_n = replaying.clone();
    let forking_n = forking.clone();
    let stop_reason_exit = stop_reason.clone();
    let stderr_exit = stderr.clone();
    let connection = tokio::spawn(async move {
        let result = Client
            .builder()
            .name("harness")
            .on_receive_notification(
                async move |n: acp::SessionNotification, _cx| {
                    let fork_replay = forking_n.load(Ordering::SeqCst) && thread_of(&s_notify, &n.session_id).is_none();
                    if !replaying_n.has(&n.session_id) && !fork_replay {
                        on_update(&s_notify, &n);
                    }
                    Ok(())
                },
                agent_client_protocol::on_receive_notification!(),
            )
            .on_receive_request(
                async move |req: acp::RequestPermissionRequest, responder, _cx| {
                    on_permission(&s_perm, req, responder);
                    Ok(())
                },
                agent_client_protocol::on_receive_request!(),
            )
            .connect_with(agent, |cx: ConnectionTo<Agent>| async move {
                let init = cx
                    .send_request(
                        acp::InitializeRequest::new(ProtocolVersion::V1)
                            .client_capabilities(client_capabilities())
                            .client_info(acp::Implementation::new("harness", env!("CARGO_PKG_VERSION"))),
                    )
                    .block_task()
                    .await;
                match init {
                    Ok(init) => {
                        let _ = ready_tx.send(Ok((cx.clone(), init)));
                        // Ends on our shutdown or when the Agent hangs up; a killed adapter can
                        // close its stdout while a parent (npx) lingers.
                        tokio::select! {
                            _ = shutdown_rx => {}
                            _ = cx.incoming_closed() => {}
                        }
                    }
                    Err(e) => {
                        let _ = ready_tx.send(Err(e.to_string()));
                    }
                }
                Ok(())
            })
            .await;
        let stopped = stop_reason_exit.lock().clone();
        let error = result.err().map(|e| with_tail(e.to_string(), &stderr_exit));
        on_exit(&s_exit, generation, stopped, error);
        drop(in_use);
    });
    session.agent_slot().state.lock().task = Some(connection.abort_handle());

    let started = match ready_rx.await {
        Ok(Ok(r)) => Ok(r),
        Ok(Err(e)) if !e.contains("incoming_transport_closed") => Err(format!("The Agent did not start (initialize failed: {e}).")),
        Ok(Err(_)) | Err(_) => Err(format!("The Agent process exited during startup ({} {}).", spec.command, spec.args.join(" "))),
    };
    let (cx, init) = match started {
        Ok(r) => r,
        Err(message) => {
            // Give stderr a moment to arrive; it usually explains the failure.
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            let message = with_tail(message, &stderr);
            log(EventKind::AgentProcessState { state: ProcessState::Failed, message: Some(message.clone()) });
            anyhow::bail!(message);
        }
    };
    log(EventKind::AgentProcessState { state: ProcessState::Ready, message: None });
    let prompt_caps = &init.agent_capabilities.prompt_capabilities;
    log(EventKind::AgentCapabilities { image: prompt_caps.image, embedded_context: prompt_caps.embedded_context });
    let methods = init.auth_methods.iter().filter_map(|m| serde_json::to_value(m).ok()).collect();
    session.agent_slot().state.lock().auth_methods = methods;
    Ok(Arc::new(AgentConn {
        generation,
        cx,
        init,
        acp_sessions: Mutex::new(HashMap::new()),
        replaying,
        forking,
        stop_reason,
        shutdown: Mutex::new(Some(shutdown_tx)),
        stamp,
    }))
}

/// What the Harness tells Agents it supports in `initialize`. Notices: Agents send hook/SDK
/// messages as `notice` instead of bold-label text glued into the reply. Terminal auth: the Harness
/// runs `terminal` auth methods in a Terminal tab (`Session::auth_in_terminal`), so Agents list them.
pub(super) fn client_capabilities() -> acp::ClientCapabilities {
    acp::ClientCapabilities::new()
        .session(acp::ClientSessionCapabilities::new().notices(acp::NoticeCapabilities::new()))
        .auth(acp::AuthCapabilities::new().terminal(true))
}

/// The process is gone: forget its connection and cancel what it left pending. In-flight Turns
/// end on their own when their prompt request fails.
pub(super) fn on_exit(session: &Arc<Session>, generation: u64, stopped: Option<String>, error: Option<String>) {
    let slot = session.agent_slot();
    let mut orphaned = Vec::new();
    let mut current = false;
    slot.update(session, |s| {
        if s.conn.as_ref().is_some_and(|c| c.generation == generation) {
            current = true;
            s.conn = None;
            orphaned = s.pending.drain().collect();
        }
    });
    for (request_id, p) in orphaned {
        session.log().append_or_report(p.thread, EventKind::PermissionResolved { request_id, option_id: None, by: Resolver::Cancelled, rule_id: None });
    }
    if current {
        session.shared().mcp.revoke(session);
    }
    let on_purpose = stopped.is_some();
    let (state, message) = match (stopped, error) {
        (Some(reason), _) => (ProcessState::Stopped, Some(reason)),
        (None, Some(e)) => (ProcessState::Failed, Some(e)),
        (None, None) => (ProcessState::Exited, None),
    };
    if current || on_purpose {
        session.log().append_or_report(None, EventKind::AgentProcessState { state, message });
        session.sync_log_detached();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(env: &[(&str, &str)]) -> crate::api::AgentInfo {
        crate::api::AgentInfo {
            id: "a".into(),
            name: "A".into(),
            command: "/bin/agent".into(),
            args: vec!["--acp".into()],
            env: env.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect(),
            source: Default::default(),
            version: Some("1.0.0".into()),
            icon: None,
            install: Default::default(),
        }
    }

    fn pairs(p: &[(&str, &str)]) -> Vec<(String, String)> {
        p.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect()
    }

    #[test]
    fn launch_layers_override_in_order_and_values_stay_out_of_argv() {
        let (quirk, _) = crate::agent_quirks::extra_env()[0];
        let layers = crate::agent_prefs::Layers {
            agent: pairs(&[(quirk, "user"), ("SPEC", "agent"), ("SECRET", "s3cret"), ("X", "agent")]),
            account: pairs(&[("X", "account")]),
            overrides: pairs(&[("HOME", "/check")]),
            ..Default::default()
        };
        let l = launch(&spec(&[("SPEC", "spec"), ("ONLY_SPEC", "1")]), "/tool:/bin", &layers);
        assert_eq!(l.env["PATH"], "/tool:/bin");
        assert_eq!(l.env[quirk], "user", "a user row overrides a quirk");
        assert_eq!((l.env["SPEC"].as_str(), l.env["ONLY_SPEC"].as_str()), ("agent", "1"), "a user row overrides the launch spec");
        assert_eq!((l.env["X"].as_str(), l.env["HOME"].as_str()), ("account", "/check"));
        let argv = l.env_args();
        assert!(argv.iter().all(|a| !a.contains("s3cret") && !a.contains('=')), "{argv:?}");
        assert_eq!(&argv[argv.len() - 2..], ["/bin/agent", "--acp"]);
        let config = l.acp_config();
        assert_eq!(config.environment().get("SECRET").map(String::as_str), Some("s3cret"));
    }

    #[test]
    fn a_user_row_merges_into_a_json_var_built_from_options() {
        let mut layers =
            crate::agent_prefs::Layers { agent: pairs(&[("CFG", r#"{"a":1,"b":"x"}"#), ("CFG", r#"{"b":"mine","c":true}"#)]), ..Default::default() };
        let other = launch(&spec(&[]), "/p", &layers);
        assert_eq!(other.env["CFG"], r#"{"b":"mine","c":true}"#, "without merge_json the row replaces it");
        layers.merge_json.insert("CFG".into());
        let l = launch(&spec(&[]), "/p", &layers);
        assert_eq!(serde_json::from_str::<serde_json::Value>(&l.env["CFG"]).unwrap(), serde_json::json!({ "a": 1, "b": "mine", "c": true }));
        // A row that is not a JSON object replaces it.
        layers.account = pairs(&[("CFG", "oops")]);
        assert_eq!(launch(&spec(&[]), "/p", &layers).env["CFG"], "oops");
    }

    #[test]
    fn launch_does_not_strip_a_name_the_user_sets() {
        let var = "ANTHROPIC_BASE_URL";
        let stripped = || vec![var.to_owned(), "CLAUDE_X".to_owned()];
        let none = launch_stripping(&spec(&[]), "/p", &Default::default(), stripped());
        assert!(none.unset.iter().any(|k| k == var) && !none.env.contains_key(var));
        let layers = crate::agent_prefs::Layers { agent: pairs(&[(var, "http://mine")]), ..Default::default() };
        let mine = launch_stripping(&spec(&[]), "/p", &layers, stripped());
        assert_eq!(mine.unset, ["CLAUDE_X"]);
        assert!(!mine.unset.iter().any(|k| k == var), "{:?}", mine.unset);
        assert_eq!(mine.env[var], "http://mine");
        assert_eq!(mine.env_args().iter().filter(|a| *a == "-u").count(), mine.unset.len());
    }

    #[test]
    fn the_stamp_changes_with_env_and_version() {
        let a = launch(&spec(&[]), "/p", &Default::default());
        let layers = crate::agent_prefs::Layers { agent: pairs(&[("X", "1")]), ..Default::default() };
        let b = launch(&spec(&[]), "/p", &layers);
        assert_eq!(a.stamp(Some("1".into())), a.stamp(Some("1".into())));
        assert_ne!(a.stamp(Some("1".into())), b.stamp(Some("1".into())));
        assert_ne!(a.stamp(Some("1".into())), a.stamp(Some("2".into())));
    }

    #[test]
    fn initialize_offers_terminal_auth() {
        let caps = serde_json::to_value(client_capabilities()).unwrap();
        assert_eq!(caps["auth"]["terminal"], true, "{caps}");
        assert!(caps["session"]["notices"].is_object(), "{caps}");
    }

    #[test]
    fn a_cancel_marks_only_a_thread_with_a_turn_in_flight() {
        let slot = AgentSlot::default();
        let thread: ThreadId = "t".into();
        assert!(!slot.mark_cancelling(&thread));
        assert!(!slot.cancelling(&thread), "no Turn: nothing to leave behind for the next one");
        slot.state.lock().turns.insert(thread.clone(), 1);
        assert!(slot.mark_cancelling(&thread));
        assert!(slot.cancelling(&thread));
    }

    #[test]
    fn only_the_loading_agent_session_is_muted_and_only_while_it_loads() {
        let replaying = Arc::new(Replaying::default());
        let (loading, live) = (acp::SessionId::new("fake-1"), acp::SessionId::new("fake-2"));
        let guard = replaying.start(&loading);
        assert!(replaying.has(&loading));
        assert!(!replaying.has(&live), "another Thread's Agent Session keeps streaming");
        drop(guard);
        assert!(!replaying.has(&loading));
    }
}
