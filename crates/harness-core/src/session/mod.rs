//! A Session: its Session Directory, Session Log, and the Agent connection backing its Threads.

mod added_files;
mod apps;
mod artifacts;
mod comments;
mod frontend;
mod meta;
mod note;
mod shared;
mod workspace;

#[cfg(test)]
mod dangling_tests;
#[cfg(test)]
pub(crate) mod projection_tests;
#[cfg(test)]
mod scaling_tests;

pub use apps::{NewApp, slug as app_slug};
pub use frontend::{FrontendErrorEntry, FrontendItem, MAX_FRONTEND_ERROR_LEN, MAX_FRONTEND_ERRORS, RENDER_UI};
pub(crate) use meta::title_from_text;
pub use meta::{BranchPrMeta, PrStatusMeta, QUICK_TITLE, SessionMeta, SideOrigin, WorkspaceMeta};
pub use shared::Shared;
pub use workspace::{PrPlan, PrWatch};

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use crate::api::{AgentInfo, EventKind, SessionId, SessionStatus, SessionSummary, ThreadId};
use crate::log::{SessionLog, now_ms};
use crate::permissions::Policy;
use frontend::FrontendRequests;
use meta::write_meta;
use workspace::shown_pr;

pub struct Session {
    dir: PathBuf,
    meta: Arc<parking_lot::Mutex<SessionMeta>>,
    /// Writes `session.json` for `meta`, outside its lock and in version order.
    meta_disk: Arc<meta::MetaDisk>,
    log: SessionLog,
    agent: crate::acp::AgentSlot,
    jobs: crate::acp::JobWatchers,
    shared: Arc<Shared>,
    /// Serializes Session State writes (`state.json` + `StateChanged`).
    state_lock: parking_lot::Mutex<()>,
    /// Serializes Session Note writes (check `base_hash`, then write).
    note_lock: parking_lot::Mutex<()>,
    frontend_requests: FrontendRequests,
    /// Watches `panels/` once a window read a source file from it (ADR 0023).
    panels_watch: parking_lot::Mutex<Option<crate::panels::Watcher>>,
    /// Serializes Frontend file writes (check `base_hash`, then write).
    frontend_write_lock: parking_lot::Mutex<()>,
    /// Watches `frontend/` once a window read a file with `FrontendRead`.
    frontend_watch: parking_lot::Mutex<Option<crate::panels::Watcher>>,
    /// An archive stopped the `frontend/` watch: unarchive starts it again (a board can stay on
    /// screen meanwhile; it reads only once, so no new read would start it).
    frontend_rewatch: std::sync::atomic::AtomicBool,
}

impl Session {
    #[allow(clippy::too_many_arguments)]
    pub fn create(
        dir: &Path,
        id: SessionId,
        title: String,
        folder: String,
        agent: AgentInfo,
        frontend_id: String,
        workspace: WorkspaceMeta,
        mcp_servers: Vec<String>,
        shared: Arc<Shared>,
    ) -> anyhow::Result<Self> {
        std::fs::create_dir_all(dir.join("frontend"))?;
        std::fs::create_dir_all(dir.join(crate::panels::DIR))?;
        let meta = SessionMeta {
            id: id.clone(),
            title: title.clone(),
            folder: folder.clone(),
            agent: agent.clone(),
            frontend_id: frontend_id.clone(),
            created_ms: now_ms(),
            main_thread_id: uuid::Uuid::now_v7().to_string(),
            side_threads: Vec::new(),
            agent_sessions: Default::default(),
            seeds: Default::default(),
            context_pending: Default::default(),
            fork_note_pending: Default::default(),
            origins: Default::default(),
            workspace,
            archived: false,
            unseen: false,
            mcp_servers,
            title_backfilled: true,
            quick: false,
            awaiting_first_prompt: false,
            title_from_prompt: false,
            title_explicit: false,
            agent_title: None,
            parent: None,
            initial_config: Default::default(),
            allowed_files: Vec::new(),
            account: None,
        };
        write_meta(dir, &meta)?;
        let log = SessionLog::open(id, &dir.join("log.jsonl"))?;
        log.append(None, EventKind::SessionCreated { title, frontend_id, agent_id: agent.id.clone(), folder })?;
        log.append(Some(meta.main_thread_id.clone()), EventKind::ThreadStarted { agent_id: agent.id, main: true, forked_from: None, anchor: None })?;
        log.sync()?;
        Ok(Self::from_parts(dir, meta, log, shared))
    }

    pub fn open(dir: &Path, shared: Arc<Shared>) -> anyhow::Result<Self> {
        let meta: SessionMeta = serde_json::from_slice(&std::fs::read(dir.join("session.json"))?)?;
        let log = SessionLog::open(meta.id.clone(), &dir.join("log.jsonl"))?;
        if meta.archived {
            // Archived: not written to, so what the last run left open stays as it was.
            log.skip_repair();
        }
        log.note_agent_gone()?;
        let session = Self::from_parts(dir, meta, log, shared);
        // From before Frontend writes marked a Quick Session used (`mark_used`).
        let unused = session.meta.lock().unused();
        if unused && session.has_frontend_data() {
            session.update_meta(|m| m.awaiting_first_prompt = false)?;
        }
        if !session.meta.lock().title_backfilled {
            let title = session.log.agent_title(&session.meta.lock().main_thread_id.clone())?;
            session.update_meta(|m| {
                if let Some(t) = title {
                    m.title = t;
                }
                m.title_backfilled = true;
            })?;
        }
        Ok(session)
    }

    pub(crate) fn is_main(&self, thread: Option<&ThreadId>) -> bool {
        thread.is_none_or(|t| *t == self.meta.lock().main_thread_id)
    }

    /// Sets the Session's title on purpose: Agent titles no longer replace it. Logged as
    /// `SessionInfoUpdated` on the Main Thread.
    pub fn set_title(&self, title: &str) -> anyhow::Result<()> {
        const MAX: usize = 80;
        let title: String = title.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX).collect();
        anyhow::ensure!(!title.is_empty(), "title is empty");
        let main = self.update_meta(|m| {
            m.title = title.clone();
            m.title_explicit = true;
            m.title_from_prompt = false;
            m.main_thread_id.clone()
        })?;
        self.log().append(Some(main), EventKind::SessionInfoUpdated { title: Some(title.clone()) })?;
        self.emit_status(self.id(), title, self.agent.status());
        Ok(())
    }

    /// Goes back to the automatic title: the Agent's last, else the first Main Thread prompt's,
    /// else the title it was created with (`SessionCreated`; a Quick Session not yet prompted is
    /// titled by its first prompt again). Agent titles replace it again. A Session from before
    /// `agent_title` was recorded has none: it goes to its first prompt's title, even if the Agent had titled it.
    pub fn reset_title(&self) -> anyhow::Result<()> {
        let m = self.meta();
        let from_prompt = || {
            let events = self.log().events().ok()?;
            events.iter().find_map(|e| match &e.kind {
                EventKind::TurnStarted { text, origin: None, .. } if e.thread_id.as_ref() == Some(&m.main_thread_id) => title_from_text(text),
                _ => None,
            })
        };
        let agent = m.agent_title.clone().filter(|t| !t.is_empty());
        let created = || {
            let events = self.log().events().ok()?;
            events.iter().find_map(|e| match &e.kind {
                EventKind::SessionCreated { title, .. } => Some(title.clone()),
                _ => None,
            })
        };
        let prompt = if agent.is_none() { from_prompt() } else { None };
        let from_prompt_pending = agent.is_none() && prompt.is_none() && (m.awaiting_first_prompt || m.title_from_prompt);
        let title = agent.or(prompt).or_else(created).unwrap_or_else(|| m.title.clone());
        let main = self.update_meta(|m| {
            m.title = title.clone();
            m.title_explicit = false;
            m.title_from_prompt = from_prompt_pending;
            m.main_thread_id.clone()
        })?;
        self.log().append(Some(main), EventKind::SessionInfoUpdated { title: Some(title.clone()) })?;
        self.emit_status(self.id(), title, self.agent.status());
        Ok(())
    }

    /// Records the Agent's title in `agent_title` (the main Thread's only); no write when unchanged.
    pub fn note_agent_title_on(&self, thread: Option<&ThreadId>, title: &str) {
        let title = title.trim();
        if title.is_empty() || !self.is_main(thread) || self.meta.lock().agent_title.as_deref() == Some(title) {
            return;
        }
        let _ = self.update_meta(|m| m.agent_title = Some(title.to_owned()));
    }

    pub fn note_agent_title(&self, title: &str) {
        self.note_agent_title_on(None, title);
    }

    /// A `session_info_update` title from the Agent: keeps it as `agent_title` and, unless the user
    /// set the title on purpose, makes it the Session's title. One meta write, none when nothing
    /// changed (Agents repeat the title). Only the main Thread's counts. True when the title was set
    /// on purpose: the Event is then dropped.
    pub fn apply_agent_title(&self, thread: Option<&ThreadId>, title: &str) -> bool {
        let title = title.trim();
        if !self.is_main(thread) {
            return false;
        }
        let (explicit, new_agent, new_title) = {
            let m = self.meta.lock();
            (m.title_explicit, !title.is_empty() && m.agent_title.as_deref() != Some(title), !title.is_empty() && !m.title_explicit && m.title != title)
        };
        if new_agent || new_title {
            let _ = self.update_meta(|m| {
                m.agent_title = Some(title.to_owned());
                if !m.title_explicit {
                    m.title = title.to_owned();
                }
            });
        }
        if new_title {
            self.emit_status(self.id(), title.to_owned(), self.agent.status());
        }
        explicit
    }

    fn from_parts(dir: &Path, meta: SessionMeta, log: SessionLog, shared: Arc<Shared>) -> Self {
        log.set_notifier(shared.search.notifier());
        let (session_id, events) = (meta.id.clone(), shared.clone());
        log.set_health_hook(move |change| {
            let (error, dropped) = match change {
                crate::log::LogHealth::Degraded(m) => (Some(m.clone()), 0),
                crate::log::LogHealth::Recovered { dropped } => (None, *dropped),
            };
            events.app_events.emit(crate::api::AppEvent::SessionLogHealth { session_id: session_id.clone(), error, dropped });
        });
        Self {
            dir: dir.to_owned(),
            meta: Arc::new(parking_lot::Mutex::new(meta)),
            meta_disk: Arc::new(meta::MetaDisk::new(dir)),
            log,
            agent: Default::default(),
            jobs: Default::default(),
            shared,
            state_lock: Default::default(),
            note_lock: Default::default(),
            frontend_requests: Default::default(),
            panels_watch: Default::default(),
            frontend_write_lock: Default::default(),
            frontend_watch: Default::default(),
            frontend_rewatch: Default::default(),
        }
    }

    pub fn policy(&self) -> &Policy {
        &self.shared.policy
    }

    pub fn shared(&self) -> &Arc<Shared> {
        &self.shared
    }

    pub fn agents(&self) -> &crate::agents::Agents {
        &self.shared.agents
    }

    pub async fn authenticate(&self, method_id: String) -> anyhow::Result<()> {
        self.agent.authenticate(self, method_id).await
    }

    /// Writes a `.command` script that runs the Agent's terminal auth and opens it in Terminal. It
    /// has the Agent's launch env; secret values are read from the Keychain when it runs, never
    /// written into it.
    pub async fn open_auth_terminal(&self, method_id: &str) -> anyhow::Result<()> {
        let crate::acp::TerminalAuth { agent, args: extra_args, env: extra_env, .. } = self.agent.terminal_auth(self, method_id)?;
        let account = self.meta().account;
        let (launch, layers) = crate::acp::user_launch(&self.shared, &agent, account.as_deref(), extra_env.into_iter().collect()).await?;
        let script = auth_script(&launch, &layers.secrets, &self.meta().folder, &extra_args);
        let path = std::env::temp_dir().join(format!("harness-auth-{}.command", uuid::Uuid::now_v7()));
        std::fs::write(&path, script)?;
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700))?;
        let out = crate::proc::run("open", crate::proc::Opts::new(crate::proc::LOCAL).args(["-a", "Terminal"]).arg(&path)).await?;
        anyhow::ensure!(out.success(), "could not open Terminal");
        Ok(())
    }

    /// Runs the Agent's terminal auth method in a new Terminal tab: the Agent's own launch (same
    /// env and PATH as when the Harness runs it, with the user's settings) plus the method's args
    /// and env, in the Session's folder. When it ends, a sign-in restarts the Agent process and
    /// `AuthFinished` is logged in `thread`. Returns the tab's id.
    pub async fn auth_in_terminal(self: &Arc<Self>, terminals: &crate::terminal::Terminals, method_id: &str, thread: Option<ThreadId>) -> anyhow::Result<u32> {
        let crate::acp::TerminalAuth { agent, args: extra_args, env: extra_env, name } = self.agent.terminal_auth(self, method_id)?;
        let account = self.meta().account;
        let (launch, _) = crate::acp::user_launch(&self.shared, &agent, account.as_deref(), extra_env.into_iter().collect()).await?;
        let mut args = launch.env_args();
        args.extend(extra_args);
        let cmd = crate::terminal::command(Path::new(&self.meta().folder), "/usr/bin/env", &args, &launch.env);
        // An update does not remove this version's files while the sign-in runs.
        let in_use = agent.version.as_deref().map(|v| self.agents().use_version(&agent.id, v));
        let (session, method_id, rt) = (self.clone(), method_id.to_owned(), tokio::runtime::Handle::current());
        let label = format!("Sign in: {name}");
        let on_exit = Box::new(move |code: Option<u32>, natural: bool| {
            drop(in_use);
            rt.spawn(async move { session.auth_finished(method_id, name, thread, code, natural).await });
        });
        terminals.run(&self.id(), &label, cmd, on_exit)
    }

    async fn auth_finished(self: Arc<Self>, method_id: String, method_name: String, thread: Option<ThreadId>, exit_code: Option<u32>, natural: bool) {
        // Shutdown kills every Terminal: not a cancel by the user, and the log is closing.
        if self.shared.closing.load(std::sync::atomic::Ordering::SeqCst) {
            return;
        }
        let outcome = match (natural, exit_code) {
            (false, _) => crate::api::AuthOutcome::Cancelled,
            (true, Some(0)) => crate::api::AuthOutcome::SignedIn,
            (true, _) => crate::api::AuthOutcome::Failed,
        };
        if outcome == crate::api::AuthOutcome::SignedIn {
            // The running process signed in before; a new one reads the new credentials.
            self.agent.restart("signed_in").await;
            self.note_auth(crate::api::AccountAuth::Ready);
        }
        self.log.append_or_report(thread, EventKind::AuthFinished { method_id, method_name, outcome, exit_code });
        self.sync_log().await;
    }

    /// Notes the sign-in of this Session's Agent Account as seen now; a change tells the windows
    /// (`AgentsChanged`).
    pub(crate) fn note_auth(&self, state: crate::api::AccountAuth) {
        let meta = self.meta();
        match self.shared.agent_prefs.note_auth(&meta.agent.id, meta.account.as_deref(), state) {
            Ok(true) => self.shared.app_events.emit(crate::api::AppEvent::AgentsChanged),
            Ok(false) => {}
            Err(e) => tracing::warn!("noting an account's sign-in: {e:#}"),
        }
    }

    pub fn idle_timeout(&self) -> Duration {
        self.shared.idle_timeout
    }

    pub fn id(&self) -> SessionId {
        self.meta.lock().id.clone()
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn log(&self) -> &SessionLog {
        &self.log
    }

    /// Makes the log durable (`SessionLog::sync_or_report`) without blocking the caller's runtime
    /// thread: the writer thread fsyncs, the wait and the checkpoint write run on the blocking
    /// pool. A failed sync is reported through the log's health, never an error here.
    pub async fn sync_log(self: &Arc<Self>) {
        let session = self.clone();
        tokio::task::spawn_blocking(move || session.log.sync_or_report()).await.ok();
    }

    /// `sync_log` for callers that do not wait for it.
    pub fn sync_log_detached(self: &Arc<Self>) {
        let session = self.clone();
        match tokio::runtime::Handle::try_current() {
            Ok(rt) => {
                rt.spawn_blocking(move || session.log.sync_or_report());
            }
            Err(_) => session.log.sync_or_report(),
        }
    }

    pub fn meta(&self) -> SessionMeta {
        self.meta.lock().clone()
    }

    fn emit_status(&self, session_id: SessionId, title: String, status: SessionStatus) {
        let (unused, unseen, title_explicit) = {
            let m = self.meta.lock();
            (m.unused(), m.unseen, m.title_explicit)
        };
        self.shared.app_events.emit(crate::api::AppEvent::SessionStatus { session_id, title, status, unused, unseen, title_explicit });
    }

    /// Marks that a Main Thread Turn ended unseen (`true`) or that the user viewed the Session
    /// (`false`). Emits `SessionStatus` only on a change.
    pub fn set_unseen(&self, unseen: bool) -> anyhow::Result<()> {
        let (changed, title) = self.update_meta(|m| (std::mem::replace(&mut m.unseen, unseen) != unseen, m.title.clone()))?;
        if changed {
            self.emit_status(self.id(), title, self.agent.status());
        }
        Ok(())
    }

    pub fn summary(&self) -> SessionSummary {
        self.adopt_repo();
        // The git read happens outside the `meta` lock, which every notification takes.
        let folder = self.meta.lock().folder.clone();
        let branch = crate::git::head_branch(Path::new(&folder));
        let m = self.meta.lock();
        let pr = shown_pr(m.workspace.pr, m.workspace.branch_pr.as_ref(), branch.as_deref());
        let status = m.workspace.pr_status.filter(|s| Some(s.number) == pr);
        SessionSummary {
            id: m.id.clone(),
            title: m.title.clone(),
            frontend_id: m.frontend_id.clone(),
            agent_id: m.agent.id.clone(),
            folder: m.folder.clone(),
            created_ms: m.created_ms,
            updated_ms: self.log.last_ts_ms().unwrap_or(m.created_ms),
            status: self.agent.status(),
            archived: m.archived,
            quick: m.quick,
            unused: m.unused(),
            unseen: m.unseen,
            title_explicit: m.title_explicit,
            workspace: crate::api::WorkspaceInfo {
                repo_root: m.workspace.repo_root.as_ref().map(|p| p.display().to_string()),
                source_folder: m
                    .workspace
                    .worktree
                    .as_ref()
                    .and_then(|w| {
                        let rel = Path::new(&m.folder).strip_prefix(&w.path).ok()?;
                        Some(if rel.as_os_str().is_empty() { w.repo_root.clone() } else { w.repo_root.join(rel) })
                    })
                    .map_or_else(|| m.folder.clone(), |p| p.display().to_string()),
                worktree_branch: m.workspace.worktree.as_ref().map(|w| w.branch.clone()),
                base_branch: m.workspace.worktree.as_ref().map(|w| w.base.clone()),
                pr,
                pr_state: status.map(|s| s.state),
                pr_checks: status.map(|s| s.checks),
                branch,
            },
            parent: m.parent.clone(),
            log_error: self.log.degraded(),
            account_id: m.account.clone(),
        }
    }

    pub(crate) fn thread(&self, thread_id: Option<ThreadId>) -> anyhow::Result<ThreadId> {
        let m = self.meta.lock();
        match thread_id {
            None => Ok(m.main_thread_id.clone()),
            Some(t) if t == m.main_thread_id || m.side_threads.contains(&t) => Ok(t),
            Some(t) => Err(crate::error::not_found(format!("unknown thread {t}"))),
        }
    }

    /// Starts a Turn. `origin`: another Session's Agent sent it (a parent prompting its Sub Session).
    pub async fn prompt(
        self: &Arc<Self>,
        thread_id: Option<ThreadId>,
        text: String,
        attachments: Vec<crate::api::AttachmentInput>,
        origin: Option<crate::api::PromptOrigin>,
    ) -> anyhow::Result<crate::acp::TurnStart> {
        self.prompt_with_voice(thread_id, text, attachments, origin, crate::acp::TurnVoice::default()).await
    }

    /// `prompt` with the Voice Recordings it carries (ADR 0044), listed in `TurnStarted.voice`.
    pub async fn prompt_with_voice(
        self: &Arc<Self>,
        thread_id: Option<ThreadId>,
        text: String,
        attachments: Vec<crate::api::AttachmentInput>,
        origin: Option<crate::api::PromptOrigin>,
        voice: crate::acp::TurnVoice,
    ) -> anyhow::Result<crate::acp::TurnStart> {
        self.log.writable()?;
        let thread = self.thread(thread_id)?;
        self.note_first_prompt(&thread, &text)?;
        self.adopt_repo();
        crate::acp::prompt(self.clone(), thread, text, attachments, origin, voice).await
    }

    /// A Quick Session is used from its first prompt on, and takes its title from the first one
    /// on the Main Thread. The Agent's own title replaces that later (`apply_agent_title`).
    fn note_first_prompt(&self, thread: &ThreadId, text: &str) -> anyhow::Result<()> {
        let is_main = self.is_main(Some(thread));
        let m = self.meta();
        if !m.awaiting_first_prompt && !(m.title_from_prompt && is_main) {
            return Ok(());
        }
        let title = if is_main && m.title_from_prompt { title_from_text(text) } else { None };
        self.update_meta(|m| {
            m.awaiting_first_prompt = false;
            if is_main && title.is_some() {
                m.title_from_prompt = false;
            }
            if let Some(t) = &title {
                m.title = t.clone();
            }
        })?;
        // Only when something shown changed: the title, or `unused` (also without a new title).
        if title.is_some() || m.unused() {
            self.emit_status(self.id(), title.unwrap_or(m.title), self.agent.status());
        }
        Ok(())
    }

    /// A Quick Session nobody used: no prompt, no Frontend data, nothing in its folder, not archived.
    pub fn is_discardable(&self) -> bool {
        let m = self.meta();
        m.unused() && !m.archived && dir_empty(Path::new(&m.folder)) && !self.has_frontend_data()
    }

    /// Something in `frontend/` (e.g. a canvas drawn on), in `panels/`, or Session State.
    fn has_frontend_data(&self) -> bool {
        !dir_empty(&self.dir.join("frontend")) || !dir_empty(&self.dir.join(crate::panels::DIR)) || self.dir.join("state.json").exists()
    }

    /// A Quick Session is used once the user writes Frontend data or Session State (e.g. draws on a
    /// canvas), not only from its first prompt: it then shows in the Session list and stays.
    pub(crate) fn mark_used(&self) {
        if !self.meta().unused() {
            return;
        }
        match self.update_meta(|m| m.awaiting_first_prompt = false) {
            Ok(()) => self.emit_status(self.id(), self.meta().title, self.agent.status()),
            Err(e) => tracing::warn!("marking quick session {} used: {e:#}", self.id()),
        }
    }

    /// Removes the Session Directory and, for a Quick Session, the folder the Harness made.
    /// The folder's name must be the Session id, so bad metadata can never delete another folder.
    pub fn remove_files(&self) -> anyhow::Result<()> {
        let m = self.meta();
        // Stop the log first: an Agent's late exit must not write into the directory being removed.
        self.log.close();
        self.panels_watch.lock().take();
        self.frontend_watch.lock().take();
        crate::fsutil::remove_dir_all(&self.dir)?;
        let folder = Path::new(&m.folder);
        if m.quick && folder.file_name().is_some_and(|n| n == m.id.as_str()) && folder.exists() {
            std::fs::remove_dir_all(folder)?;
        }
        Ok(())
    }

    /// A stored attachment as `(mime, base64)`.
    pub fn read_attachment(&self, path: &str) -> anyhow::Result<(String, String)> {
        crate::attachments::read(&self.dir, path)
    }

    pub async fn continue_with_summary(
        self: &Arc<Self>,
        thread_id: Option<ThreadId>,
        text: Option<String>,
        attachments: Vec<crate::api::AttachmentInput>,
    ) -> anyhow::Result<()> {
        let thread = self.thread(thread_id)?;
        crate::acp::continue_with_summary(self.clone(), thread.clone()).await?;
        if let Some(text) = text {
            crate::acp::prompt(self.clone(), thread, text, attachments, None, crate::acp::TurnVoice::default()).await?;
        }
        Ok(())
    }

    /// Starts the Agent and the Main Thread's Agent Session in the background (see `Command::WarmUp`).
    /// Only for a Thread that never had one: resuming waits for the next prompt.
    pub fn warm_up(self: &Arc<Self>) {
        let m = self.meta();
        if m.archived || m.agent_sessions.contains_key(&m.main_thread_id) || self.log.read_only_reason().is_some() {
            return;
        }
        let session = self.clone();
        tokio::spawn(async move {
            if let Err(e) = crate::acp::warm_up(session, m.main_thread_id).await {
                tracing::debug!("warm-up: {e:#}");
            }
        });
    }

    /// Opens a Side Thread; its Agent Session starts with the first prompt. Returns the Thread and
    /// whether that will be a fork of the Main Thread's Agent Session. With an `anchor` it is an
    /// Inline Thread (ADR 0031).
    pub fn start_side_thread(
        &self,
        seed: Option<String>,
        source: crate::api::ThreadStart,
        mode: Option<String>,
        anchor: Option<crate::api::TextAnchor>,
    ) -> anyhow::Result<(ThreadId, bool)> {
        self.log.writable()?;
        let thread = uuid::Uuid::now_v7().to_string();
        let main = self.meta().main_thread_id;
        let events = self.log.events()?;
        if let Some(anchor) = &anchor {
            check_anchor(&events, &main, source, anchor)?;
        }
        let point = crate::summary::last_finished_turn(&events, &main);
        let forked = source == crate::api::ThreadStart::Fork && self.meta().agent_sessions.contains_key(&main);
        let agent_id = self.update_meta(|m| {
            m.side_threads.push(thread.clone());
            if let Some(seed) = seed {
                m.seeds.insert(thread.clone(), seed);
            }
            m.origins.insert(thread.clone(), SideOrigin { point: point.clone(), source, mode });
            m.agent.id.clone()
        })?;
        let forked_from = (source != crate::api::ThreadStart::Fresh).then_some(point);
        self.log.append(Some(thread.clone()), EventKind::ThreadStarted { agent_id, main: false, forked_from, anchor })?;
        Ok((thread, forked))
    }

    /// Resolves or reopens a Side Thread. Logs nothing when it is already in that state.
    pub fn resolve_side_thread(&self, thread: &ThreadId, resolved: bool) -> anyhow::Result<()> {
        self.log.writable()?;
        let m = self.meta();
        if *thread == m.main_thread_id {
            return Err(crate::error::invalid("the Main Thread cannot be resolved"));
        }
        if !m.side_threads.contains(thread) {
            return Err(crate::error::not_found(format!("unknown thread {thread}")));
        }
        let now = self
            .log
            .events()?
            .iter()
            .rev()
            .filter(|e| e.thread_id.as_ref() == Some(thread))
            .find_map(|e| match e.kind {
                EventKind::SideThreadResolved { resolved } => Some(resolved),
                _ => None,
            })
            .unwrap_or(false);
        if now != resolved {
            self.log.append(Some(thread.clone()), EventKind::SideThreadResolved { resolved })?;
        }
        Ok(())
    }

    /// Whether the Thread is a Side Thread started without the Main Thread's conversation.
    pub fn is_fresh_side(&self, thread: &ThreadId) -> bool {
        self.meta().origins.get(thread).is_some_and(|o| o.source == crate::api::ThreadStart::Fresh)
    }

    pub async fn cancel(self: &Arc<Self>, thread_id: Option<ThreadId>) -> anyhow::Result<()> {
        let thread = self.thread(thread_id)?;
        self.agent.cancel(self, &thread).await
    }

    pub async fn resolve_permission(self: &Arc<Self>, request_id: &str, option_id: Option<String>, global: bool) -> anyhow::Result<()> {
        self.agent.resolve_permission(self, request_id, option_id, global).await
    }

    pub async fn set_config_option(self: &Arc<Self>, thread_id: Option<ThreadId>, config_id: String, value: String) -> anyhow::Result<()> {
        let thread = self.thread(thread_id)?;
        crate::acp::set_config_option(self.clone(), thread, config_id, value).await
    }

    pub async fn set_mode(self: &Arc<Self>, thread_id: Option<ThreadId>, mode_id: String) -> anyhow::Result<()> {
        let thread = self.thread(thread_id)?;
        crate::acp::set_mode(self.clone(), thread, mode_id).await
    }

    /// Whether a Turn of `thread` is in flight: counted by the Agent slot, or started in the log and
    /// not ended yet (the slot stops counting just before `TurnEnded` is logged).
    pub fn thread_working(&self, thread: &ThreadId) -> anyhow::Result<bool> {
        if self.agent.thread_working(thread) {
            return Ok(true);
        }
        // A log that is not written to (newer Harness, archived) is not repaired: what it left open is not running.
        if self.log.read_only_reason().is_some() || self.meta().archived {
            return Ok(false);
        }
        self.log.thread_turn_open(thread)
    }

    pub(crate) fn job_watchers(&self) -> &crate::acp::JobWatchers {
        &self.jobs
    }

    /// Stops what runs for the Session: its job watchers, its `frontend/` watch and its Agent process. The one path for
    /// archive and delete (shutdown stops them in `shutdown_stop`, which also waits).
    pub(crate) fn stop_processes(&self, reason: &str) {
        self.jobs.stop_all();
        self.frontend_watch.lock().take();
        self.agent.shutdown(reason);
    }

    /// Harness shutdown, part 1: no more watchers or Agent starts; stops the Agent, which ends its Turns in
    /// the log as cancelled, and waits for that, at most `grace`.
    pub(crate) async fn shutdown_stop(self: &Arc<Self>, grace: Duration) {
        self.jobs.close();
        self.agent.close("app_restart", grace).await;
    }

    /// Harness shutdown, part 2: writes what this run appended to disk, then refuses later appends.
    /// Blocking. A read-only log (from a newer build) is left alone; `session.json` is written on
    /// every change, so it is not written again.
    pub(crate) fn shutdown_flush(&self) {
        if self.log.read_only_reason().is_some() {
            return;
        }
        if self.log.is_dirty()
            && let Err(e) = self.log.sync()
        {
            tracing::warn!("flushing the Session Log of {} at shutdown: {e:#}", self.dir.display());
        }
        self.log.close();
    }

    pub(crate) fn agent_slot(&self) -> &crate::acp::AgentSlot {
        &self.agent
    }

    pub fn set_status(&self, status: SessionStatus) {
        self.log.append_or_report(None, EventKind::SessionStatusChanged { status });
        let (session_id, title) = {
            let m = self.meta.lock();
            (m.id.clone(), m.title.clone())
        };
        self.emit_status(session_id, title, status);
        // The Agent may have opened a PR; look in the background (not without a runtime, e.g. sync tests).
        if status == SessionStatus::Idle
            && let Ok(rt) = tokio::runtime::Handle::try_current()
        {
            let watch = self.pr_watch();
            drop(rt.spawn(async move { watch.find().await }));
        }
    }
}

/// Refuses an Inline Thread anchor unless it points to a finished Main Thread agent message: the
/// Event at `seq` is the Main Thread's own `AgentMessageChunk`, and a later Main `TurnEnded` exists.
/// Then the fork point always covers the anchored message.
/// The `.command` script of `open_auth_terminal`: strips what the launch strips, exports its env
/// (secrets read from the Keychain at run time, by `secrets`' keys), then runs the Agent plus `extra_args` in `folder`.
fn auth_script(launch: &crate::acp::Launch, secrets: &std::collections::BTreeMap<String, String>, folder: &str, extra_args: &[String]) -> String {
    let quote = |s: &str| format!("'{}'", s.replace('\'', r"'\''"));
    let mut script = String::from("#!/bin/sh\n");
    for k in &launch.unset {
        script.push_str(&format!("unset {k}\n"));
    }
    for (k, v) in &launch.env {
        match secrets.get(k) {
            Some(key) => script.push_str(&format!(
                "export {k}=\"$(security find-generic-password -s {} -a {} -w)\"\n",
                quote(crate::library::Keychain::AGENT_ENV),
                quote(key)
            )),
            None => script.push_str(&format!("export {k}={}\n", quote(v))),
        }
    }
    script.push_str(&format!("cd {}\n", quote(folder)));
    let argv: Vec<String> = std::iter::once(&launch.program).chain(&launch.args).chain(extra_args).map(|a| quote(a)).collect();
    script.push_str(&format!("exec {}\n", argv.join(" ")));
    script
}

fn check_anchor(events: &[Arc<crate::api::Event>], main: &ThreadId, source: crate::api::ThreadStart, anchor: &crate::api::TextAnchor) -> anyhow::Result<()> {
    if source == crate::api::ThreadStart::Fresh {
        return Err(crate::error::invalid("an anchored Side Thread cannot start fresh"));
    }
    if anchor.thread_id != *main {
        return Err(crate::error::invalid("an anchor must point to the Main Thread"));
    }
    let at = events.iter().find(|e| e.seq == anchor.seq).ok_or_else(|| crate::error::invalid(format!("no event at seq {}", anchor.seq)))?;
    let own_chunk = at.thread_id.as_ref() == Some(main) && matches!(&at.kind, EventKind::AgentMessageChunk { parent_tool_call_id: None, .. });
    if !own_chunk {
        return Err(crate::error::invalid(format!("event {} is not a Main Thread agent message", anchor.seq)));
    }
    let finished = events.iter().any(|e| e.seq > anchor.seq && e.thread_id.as_ref() == Some(main) && matches!(e.kind, EventKind::TurnEnded { .. }));
    if !finished {
        return Err(crate::error::conflict("the anchored message is not finished yet"));
    }
    Ok(())
}

#[cfg(test)]
mod anchor_tests {
    use super::*;
    use crate::api::{Event, TextAnchor, ThreadStart};

    fn ev(seq: u64, thread: &str, kind: EventKind) -> Arc<Event> {
        Arc::new(Event { v: 1, seq, session_id: "s".into(), thread_id: Some(thread.into()), ts_ms: 0, kind })
    }

    #[test]
    fn subagent_chunks_cannot_be_anchored() {
        let chunk = |parent: Option<&str>| EventKind::AgentMessageChunk { text: "x".into(), parent_tool_call_id: parent.map(Into::into) };
        let events = vec![
            ev(
                0,
                "m",
                EventKind::TurnStarted {
                    turn_id: "t".into(),
                    text: "hi".into(),
                    context: None,
                    attachments: vec![],
                    origin: None,
                    voice: vec![],
                    voice_timelines: vec![],
                },
            ),
            ev(1, "m", chunk(Some("task-1"))),
            ev(2, "m", chunk(None)),
            ev(3, "m", EventKind::TurnEnded { turn_id: "t".into(), stop_reason: "end_turn".into() }),
        ];
        let anchor = |seq| TextAnchor { thread_id: "m".into(), seq, quote: "x".into(), prefix: String::new(), suffix: String::new() };
        let main: ThreadId = "m".into();
        assert!(check_anchor(&events, &main, ThreadStart::Fork, &anchor(1)).is_err());
        assert!(check_anchor(&events, &main, ThreadStart::Fork, &anchor(2)).is_ok());
        assert!(check_anchor(&events, &main, ThreadStart::Seed, &anchor(2)).is_ok());
        assert!(check_anchor(&events, &main, ThreadStart::Fresh, &anchor(2)).is_err());
    }
}

#[cfg(test)]
mod auth_script_tests {
    #[test]
    fn the_auth_script_reads_secrets_from_the_keychain() {
        let layers = crate::agent_prefs::Layers {
            agent: vec![("TOKEN".into(), "s3cret".into()), ("PLAIN".into(), "it's".into())],
            secrets: [("TOKEN".to_owned(), "a/*/TOKEN".to_owned())].into(),
            ..Default::default()
        };
        let spec = crate::api::AgentInfo {
            id: "a".into(),
            name: "A".into(),
            command: "/bin/agent".into(),
            args: vec!["--x".into()],
            env: Default::default(),
            source: Default::default(),
            version: None,
            icon: None,
            install: Default::default(),
        };
        let launch = crate::acp::launch(&spec, "/p", &layers);
        let script = super::auth_script(&launch, &layers.secrets, "/w", &["--login".into()]);
        assert!(!script.contains("s3cret"), "{script}");
        assert!(script.contains("export TOKEN=\"$(security find-generic-password -s 'dev.dswbx.harness.agent-env' -a 'a/*/TOKEN' -w)\""), "{script}");
        assert!(script.contains(r"export PLAIN='it'\''s'"), "{script}");
        assert!(script.contains("export PATH='/p'") && script.ends_with("exec '/bin/agent' '--x' '--login'\n"), "{script}");
    }
}

/// True when `p` has no entries or cannot be read (e.g. it is missing).
fn dir_empty(p: &Path) -> bool {
    std::fs::read_dir(p).map(|mut d| d.next().is_none()).unwrap_or(true)
}
