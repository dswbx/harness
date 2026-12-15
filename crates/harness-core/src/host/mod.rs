//! The Harness entry point: owns Sessions and dispatches Commands.

mod boot;
mod create;
mod dispatch;
mod semantic;
mod task_start;
mod voice;

use parking_lot::RwLock;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use crate::api::{AgentInfo, AppEvent, Command, CommandResult, Event, EventSink, FrontendManifest, HarnessError, LogPage, PrRefKey, SessionId, SessionStatus};
use crate::log::SubscriptionId;
use crate::permissions::Policy;
use crate::session::{Session, Shared};

pub use boot::{builtin_frontends, default_data_dir};
pub(crate) use create::{AccountPick, NewSession};

/// Default for `Shared::idle_timeout`.
pub const IDLE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15 * 60);
/// Default for `Shared::cancel_grace`.
pub const CANCEL_GRACE: std::time::Duration = std::time::Duration::from_secs(10);
/// Default for `Shared::restore_retries`.
pub const RESTORE_RETRIES: [std::time::Duration; 3] =
    [std::time::Duration::from_secs(2), std::time::Duration::from_secs(5), std::time::Duration::from_secs(15)];

/// Default for `Options::app_ready_timeout`.
pub const APP_READY_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);

/// Default for `Options::shutdown_timeout`.
pub const SHUTDOWN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

pub struct Options {
    /// The most `Harness::shutdown` takes before it gives up waiting.
    pub shutdown_timeout: std::time::Duration,
    pub idle_timeout: std::time::Duration,
    pub restore_retries: Vec<std::time::Duration>,
    pub cancel_grace: std::time::Duration,
    pub registry_url: String,
    /// Where MCP Library secrets live; the Keychain by default.
    pub secrets: Box<dyn crate::library::Secrets>,
    /// Where secret Agent env values live; the Keychain by default.
    pub agent_secrets: Box<dyn crate::library::Secrets>,
    /// Where the Linear API key lives; the Keychain by default.
    pub linear_secrets: Box<dyn crate::library::Secrets>,
    /// Command and args that run the stdio MCP shim (see `Shared::mcp_shim`).
    pub mcp_shim: Option<(String, Vec<String>)>,
    /// Command and args of the App supervisor (`harness app-run`); `None` runs Apps without one.
    pub app_runner: Option<(String, Vec<String>)>,
    /// How long an App may take to listen on its port before it is `Failed`.
    pub app_ready_timeout: std::time::Duration,
    /// How often an Agent update that waits for working Sessions looks again.
    pub agent_update_poll: std::time::Duration,
    /// Semantic search uses this embedder instead of downloading and starting the `harness-embed`
    /// helper (tests).
    pub embedder: Option<Arc<dyn crate::search::Embedder>>,
    /// Voice input installs and runs these instead of the build's pins (tests: made-up models
    /// and a fake helper). `None`: `voice::install::Pins::current()`.
    pub voice_pins: Option<crate::voice::install::Pins>,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            shutdown_timeout: SHUTDOWN_TIMEOUT,
            idle_timeout: IDLE_TIMEOUT,
            restore_retries: RESTORE_RETRIES.to_vec(),
            cancel_grace: CANCEL_GRACE,
            registry_url: crate::agents::REGISTRY_URL.to_owned(),
            secrets: Box::new(crate::library::Keychain::new(crate::library::Keychain::MCP)),
            agent_secrets: Box::new(crate::library::Keychain::new(crate::library::Keychain::AGENT_ENV)),
            linear_secrets: Box::new(crate::library::Keychain::new(crate::library::Keychain::LINEAR)),
            mcp_shim: None,
            app_runner: None,
            app_ready_timeout: APP_READY_TIMEOUT,
            agent_update_poll: crate::agent_updates::WAIT_POLL,
            embedder: None,
            voice_pins: None,
        }
    }
}

pub struct Harness {
    data_dir: PathBuf,
    shared: Arc<Shared>,
    sessions: RwLock<HashMap<SessionId, Arc<Session>>>,
    terminals: crate::terminal::Terminals,
    /// The Sessions' running Apps (ADR 0035).
    apps: crate::apps::Apps,
    /// Semantic search: the helper install and process, following the Search setting.
    semantic: Arc<semantic::SemanticControl>,
    /// Voice input (ADR 0047): the helper install and process, following the Voice setting, and
    /// the recordings that run.
    voice: Arc<voice::VoiceControl>,
    /// When the PR states of the Session list were last refreshed.
    prs_refreshed: parking_lot::Mutex<Option<std::time::Instant>>,
    /// Background fetches that refresh a Worktree's base; stopped by `shutdown`.
    base_fetches: crate::git::BaseFetches,
    /// Agent Accounts of Sessions being created, and accounts being removed.
    account_claims: create::AccountClaims,
    /// Set once `shutdown` is done, so a second call returns at once.
    shut_down: tokio::sync::OnceCell<()>,
    shutdown_timeout: std::time::Duration,
    /// Holds the data directory lock for as long as the Harness lives.
    _lock: std::fs::File,
}

impl Harness {
    /// Looks up the PRs of the listed Sessions in the background (one `gh` call, at most once a minute), so the Session
    /// list shows their state; Sessions whose PR changed are listed again.
    fn refresh_pr_states(&self) {
        let Ok(rt) = tokio::runtime::Handle::try_current() else { return };
        {
            let mut last = self.prs_refreshed.lock();
            if last.is_some_and(|t| t.elapsed() < std::time::Duration::from_secs(60)) {
                return;
            }
            *last = Some(std::time::Instant::now());
        }
        let watches: Vec<_> = self.sessions.read().values().filter(|s| !s.meta().archived).map(|s| s.pr_watch()).collect();
        let shared = self.shared.clone();
        drop(rt.spawn(async move {
            let mut found = vec![];
            for w in watches {
                let Some((folder, number)) = w.shown() else { continue };
                if let Some(repo) = shared.pr_refs.repo_of(&folder).await {
                    found.push((w, PrRefKey { repo, number }));
                }
            }
            if found.is_empty() {
                return;
            }
            let Ok(prs) = shared.pr_refs.lookup(found.iter().map(|f| f.1.clone()).collect()).await else { return };
            for ((w, _), pr) in found.iter().zip(prs) {
                if let Some(pr) = pr {
                    w.note(&pr);
                }
            }
        }));
    }

    /// `data_dir` is the app data folder; Session Directories live in `data_dir/sessions/<id>/`.
    pub fn new(data_dir: PathBuf) -> anyhow::Result<Arc<Self>> {
        Self::with_options(data_dir, Vec::new(), Options::default())
    }

    /// Like `new`, plus fixed Agents that are listed but not persisted (tests, development).
    pub fn with_agents(data_dir: PathBuf, agents: Vec<AgentInfo>) -> anyhow::Result<Arc<Self>> {
        Self::with_options(data_dir, agents, Options::default())
    }

    pub fn with_options(data_dir: PathBuf, agents: Vec<AgentInfo>, options: Options) -> anyhow::Result<Arc<Self>> {
        crate::env::warm_up();
        let sessions_dir = data_dir.join("sessions");
        std::fs::create_dir_all(&sessions_dir)?;
        let lock = crate::fsutil::lock_dir(&data_dir)?;
        let shared = Arc::new(Shared {
            policy: Policy::open(data_dir.join("permissions.json"))?,
            idle_timeout: options.idle_timeout,
            restore_retries: options.restore_retries,
            cancel_grace: options.cancel_grace,
            agents: crate::agents::Agents::open(&data_dir, options.registry_url, agents)?,
            agent_prefs: crate::agent_prefs::Prefs::open(&data_dir, options.agent_secrets)?,
            updates: crate::agent_updates::AgentUpdater::new(options.agent_update_poll),
            frontends: RwLock::new(Vec::new()),
            mcp: Default::default(),
            library: crate::library::Library::open(data_dir.join("mcp.json"), options.secrets)?,
            mcp_shim: options.mcp_shim,
            app_events: Default::default(),
            prompts_dir: data_dir.join("prompts"),
            instructions: crate::instructions::Instructions::new(&data_dir),
            pr_refs: Default::default(),
            linear: crate::linear::Linear::new(data_dir.clone(), options.linear_secrets),
            artifacts: crate::shared::SharedArtifacts::open(data_dir.join(crate::shared::DIR))?,
            tasks: crate::tasks::Tasks::open(data_dir.join(crate::tasks::DIR))?,
            host: Default::default(),
            notices: Default::default(),
            closing: Default::default(),
            search: crate::search::SearchIndex::open(&data_dir),
        });
        // One watch on `shared/` for the life of the Host (ADR 0024 addendum): changes from any
        // Session, the no-Session view or an editor reach every View.
        let weak = Arc::downgrade(&shared);
        shared.artifacts.start_watch(move |id| {
            let Some(shared) = weak.upgrade() else { return };
            let listed = shared.artifacts.refresh(&id);
            shared.app_events.emit(AppEvent::SharedArtifactChanged { id });
            if listed {
                shared.app_events.emit(AppEvent::SharedArtifactsChanged);
            }
        });
        let mut sessions = HashMap::new();
        for entry in std::fs::read_dir(&sessions_dir)? {
            let dir = entry?.path();
            match Session::open(&dir, shared.clone()) {
                // The app closed while this Quick Session was still unused.
                Ok(s) if s.is_discardable() => {
                    if let Err(e) = s.remove_files().and_then(|()| shared.policy.forget_session(&s.id())) {
                        tracing::warn!("removing empty quick session {}: {e:#}", dir.display());
                    }
                }
                Ok(s) => {
                    sessions.insert(s.id().clone(), Arc::new(s));
                }
                Err(e) => tracing::warn!("skipping session {}: {e:#}", dir.display()),
            }
        }
        scan_repos(&shared, sessions.values().filter_map(|s| s.meta().repo_folder()).collect());
        let app_events = shared.clone();
        let terminals = crate::terminal::Terminals::new(move |session_id| {
            app_events.app_events.emit(AppEvent::TerminalsChanged { session_id: session_id.to_owned() });
        });
        let app_events = shared.clone();
        let apps = crate::apps::Apps::new(
            crate::apps::Config { run_dir: data_dir.join("run").join("apps"), runner: options.app_runner, ready_timeout: options.app_ready_timeout },
            move |e| app_events.app_events.emit(e),
        );
        let shutdown_timeout = options.shutdown_timeout;
        let backend = match options.embedder {
            Some(e) => semantic::SemanticBackend::Fixed(e),
            None => semantic::SemanticBackend::Helper,
        };
        let semantic = Arc::new(semantic::SemanticControl::start(Arc::downgrade(&shared), &data_dir, backend, semantic::setting_on(&data_dir)));
        let voice = Arc::new(voice::VoiceControl::start(&data_dir, voice::settings(&data_dir).enabled, options.voice_pins));
        let host = Arc::new(Self {
            data_dir,
            shared,
            sessions: RwLock::new(sessions),
            terminals,
            apps,
            semantic,
            voice,
            prs_refreshed: Default::default(),
            base_fetches: Default::default(),
            account_claims: Default::default(),
            shut_down: Default::default(),
            shutdown_timeout,
            _lock: lock,
        });
        let _ = host.shared.host.set(Arc::downgrade(&host));
        crate::sub_sessions::watch(&host);
        dispatch::start_search(&host.shared);
        Ok(host)
    }

    /// URL of the Harness MCP (starts it). For diagnostics and tests.
    pub async fn mcp_url(&self) -> anyhow::Result<String> {
        self.shared.mcp.url().await
    }

    pub fn register_frontend(&self, manifest: FrontendManifest) {
        let mut frontends = self.shared.frontends.write();
        frontends.retain(|f| f.id != manifest.id);
        frontends.push(manifest);
    }

    /// The Sub Sessions a Session started (`parent.session_id` names it).
    pub(crate) fn children(&self, session_id: &str) -> Vec<Arc<Session>> {
        let mut children: Vec<Arc<Session>> =
            self.sessions.read().values().filter(|s| s.meta().parent.is_some_and(|p| p.session_id == session_id)).cloned().collect();
        children.sort_by_key(|s| s.meta().created_ms);
        children
    }

    /// A Session's title, if it exists.
    pub(crate) fn session_title(&self, session_id: &str) -> Option<String> {
        self.sessions.read().get(session_id).map(|s| s.meta().title)
    }

    /// Deletes a Session and, first, its Sub Sessions. A child that cannot be deleted (unmerged
    /// work, without `force`) stops it before the parent is touched; children deleted before it
    /// stay deleted. A Session whose own check refuses at first is left running. Its Terminals,
    /// Apps and Agent are then stopped and the check runs again, so work they wrote meanwhile is
    /// never removed: a refusal then leaves the Session stopped, its Apps startable.
    pub(crate) async fn delete_session(&self, session_id: &SessionId, force: bool) -> anyhow::Result<()> {
        for child in self.children(session_id) {
            Box::pin(self.delete_session(&child.id(), force)).await?;
        }
        let session = self.session(session_id)?;
        session.check_delete(force).await?;
        self.terminals.kill_all(session_id);
        let closed = self.apps.stop_session(session_id).await;
        session.stop_processes("deleted");
        let removed = match session.check_delete(force).await {
            Ok(()) => session.delete_workspace().await,
            Err(e) => Err(e),
        };
        if let Err(e) = removed {
            self.reopen_apps(&session, closed);
            return Err(e);
        }
        self.apps.forget_session(session_id);
        self.sessions.write().remove(session_id);
        session.remove_files()?;
        let shared = self.shared.clone();
        let id = session_id.clone();
        tokio::task::spawn_blocking(move || shared.search.forget(&id)).await?;
        if self.shared.artifacts.forget_session(session_id) {
            self.shared.app_events.emit(AppEvent::SharedArtifactsChanged);
        }
        let ids = self.shared.tasks.forget_session(session_id);
        if !ids.is_empty() {
            self.shared.tasks.emit_changed(&self.shared.app_events, ids);
        }
        self.shared.policy.forget_session(session_id)
    }

    /// After an archive or delete failed: lets the Session's Apps start again when this call closed
    /// them (`closed`) and the Session is still there and not archived.
    pub(in crate::host) fn reopen_apps(&self, session: &Session, closed: bool) {
        let id = session.id();
        if closed && self.sessions.read().contains_key(&id) && !session.meta().archived {
            self.apps.open_session(&id);
        }
    }

    /// Stops everything the Harness runs, then returns; at most `Options::shutdown_timeout`. Commands
    /// fail from the first call on. Per Session: its job watchers stop, its Agent process (group)
    /// is stopped and a Turn that was running ends in the log as `cancelled`, the Session Log is
    /// written to disk and closed. Terminals, Apps, the Harness MCP and an Agent install or update
    /// in flight stop too. Safe to call again:
    /// later calls wait for the first and return.
    pub async fn shutdown(&self) {
        self.shared.closing.store(true, std::sync::atomic::Ordering::SeqCst);
        self.shared.updates.wake();
        self.shut_down.get_or_init(|| self.shutdown_once()).await;
    }

    /// How many Sessions have a Turn in flight now (working, or waiting on the user mid-Turn).
    pub fn busy_sessions(&self) -> usize {
        self.sessions.read().values().filter(|s| s.agent_slot().status() != SessionStatus::Idle).count()
    }

    /// How many unarchived Sessions of Agent `agent_id` have a Turn in flight now.
    pub(crate) fn working_sessions(&self, agent_id: &str) -> u32 {
        let working = self.sessions.read().values().filter(|s| s.meta().agent.id == agent_id && s.agent_slot().status() != SessionStatus::Idle).count();
        u32::try_from(working).unwrap_or(u32::MAX)
    }

    pub(crate) fn shared(&self) -> &Arc<Shared> {
        &self.shared
    }

    /// The most `shutdown` takes.
    pub fn shutdown_timeout(&self) -> std::time::Duration {
        self.shutdown_timeout
    }

    async fn shutdown_once(&self) {
        let started = std::time::Instant::now();
        // Sessions with activity this run first: they are the ones with something to write.
        let mut sessions: Vec<Arc<Session>> = self.sessions.read().values().cloned().collect();
        sessions.sort_by_key(|s| !s.log().is_dirty());
        self.terminals.kill_everything();
        self.shared.mcp.stop();
        // The helper first (it is killed, so a batch in flight fails at once), then the indexer
        // and embed worker (they end after their current batch); joined off the runtime. Both
        // share one deadline.
        let (shared, semantic, voice) = (self.shared.clone(), self.semantic.clone(), self.voice.clone());
        let stop_timeout = self.shutdown_timeout / 5;
        let search = tokio::task::spawn_blocking(move || {
            let until = std::time::Instant::now() + stop_timeout;
            // Running recordings are marked `failed`, the voice helper is killed.
            voice.shutdown(stop_timeout / 2);
            semantic.shutdown(until.saturating_duration_since(std::time::Instant::now()));
            shared.search.shutdown(until.saturating_duration_since(std::time::Instant::now()));
        });
        self.base_fetches.abort_all().await;
        // The Agent's process group goes with its connection (the ACP crate kills it on drop).
        let grace = self.shutdown_timeout * 3 / 5;
        let stopping = futures_util::future::join_all(sessions.iter().map(|s| s.shutdown_stop(grace)));
        // Apps get SIGKILL before the grace ends.
        let apps = self.apps.stop_everything(grace * 4 / 5);
        // An Agent install or update in flight: its npm, uv or check process group is killed.
        let installs = self.shared.agents.stop_installs();
        if tokio::time::timeout(grace, futures_util::future::join3(stopping, apps, installs)).await.is_err() {
            tracing::warn!("shutdown: an Agent did not stop within {grace:?}");
        }
        let left = self.shutdown_timeout.saturating_sub(started.elapsed()).max(std::time::Duration::from_millis(500));
        let flushing = tokio::task::spawn_blocking(move || sessions.iter().for_each(|s| s.shutdown_flush()));
        if tokio::time::timeout(left, flushing).await.is_err() {
            tracing::warn!("shutdown: writing the Session Logs took longer than {left:?}");
        }
        // Waits at most `stop_timeout` itself.
        let _ = search.await;
    }

    fn ensure_open(&self) -> anyhow::Result<()> {
        if self.shared.closing.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(crate::error::unavailable("the Harness is shutting down"));
        }
        Ok(())
    }

    /// How many job watchers the Session has now; the counter keeps working after the Session is
    /// deleted. For tests.
    #[doc(hidden)]
    pub fn job_watcher_counter(&self, session_id: &str) -> anyhow::Result<impl Fn() -> usize + Send + Sync + use<>> {
        let watchers = self.session(session_id)?.job_watchers().clone();
        Ok(move || watchers.len())
    }

    /// How many `session_wait`s wait for the Sub Session now. For tests.
    #[doc(hidden)]
    pub fn sub_session_waits(&self, child_id: &str) -> usize {
        self.shared.notices.waits_for(&child_id.to_owned())
    }

    pub async fn execute(&self, cmd: Command) -> Result<CommandResult, HarnessError> {
        self.ensure_open()?;
        let changes = match &cmd {
            Command::CreateSession { .. } | Command::CreateQuickSession { .. } | Command::DeleteSession { .. } | Command::DiscardEmptySession { .. } => {
                Some(AppEvent::SessionsChanged)
            }
            Command::InstallAgent { .. }
            | Command::AddCustomAgent { .. }
            | Command::RemoveAgent { .. }
            | Command::RollbackAgent { .. }
            | Command::HoldAgentVersion { .. }
            | Command::SetAgentOptions { .. }
            | Command::SetAgentEnv { .. }
            | Command::RestartAgentProcesses { .. }
            | Command::SaveAgentAccount { .. }
            | Command::RemoveAgentAccount { .. }
            | Command::SetDefaultAgentAccount { .. }
            | Command::SetAccountRules { .. } => Some(AppEvent::AgentsChanged),
            Command::ShareArtifact { .. }
            | Command::ShareMarkdown { .. }
            | Command::AttachSharedArtifact { .. }
            | Command::DetachSharedArtifact { .. }
            | Command::RenameSharedArtifact { .. }
            | Command::DeleteSharedArtifact { .. } => Some(AppEvent::SharedArtifactsChanged),
            _ => None,
        };
        // A View showing the artifact re-reads it at once, before the watcher's debounce.
        let changed = match &cmd {
            Command::RenameSharedArtifact { id, .. } | Command::DeleteSharedArtifact { id } | Command::PatchArtifactState { id, .. } => Some(id.clone()),
            _ => None,
        };
        // Other windows re-read the note.
        let note = match &cmd {
            Command::WriteNote { session_id, .. } | Command::AddNoteImages { session_id, .. } | Command::RemoveNoteImage { session_id, .. } => {
                Some(session_id.clone())
            }
            _ => None,
        };
        // Tasks the Command changes, known before it runs (`CreateTask` adds its new id after).
        let tasks = match &cmd {
            Command::CreateTask { .. } => Some(Vec::new()),
            Command::CreateSession { task: Some(t), .. } => Some(vec![t.id.clone()]),
            Command::UpdateTask { id, .. } | Command::MoveTask { id, .. } | Command::AddTaskAssets { id, .. } | Command::RemoveTaskAsset { id, .. } => {
                Some(vec![id.clone()])
            }
            // Its children move to its parent; other Tasks lose their Dependency on it.
            Command::DeleteTask { id } => Some(std::iter::once(id.clone()).chain(self.shared.tasks.delete_touches(id)).collect()),
            _ => None,
        };
        let result = self.execute_inner(cmd).await.map_err(HarnessError::from);
        if let (Ok(r), Some(mut ids)) = (&result, tasks) {
            if let CommandResult::Task { task } = r
                && !ids.contains(&task.id)
            {
                ids.push(task.id.clone());
            }
            self.shared.tasks.emit_changed(&self.shared.app_events, ids);
        }
        if let (Ok(_), Some(event)) = (&result, changes) {
            self.shared.app_events.emit(event);
        }
        if let (Ok(_), Some(id)) = (&result, changed) {
            self.shared.app_events.emit(AppEvent::SharedArtifactChanged { id });
        }
        if let (Ok(_), Some(session_id)) = (&result, note) {
            self.shared.app_events.emit(AppEvent::NoteChanged { session_id });
        }
        // A settings file loaded by this Command did not load.
        if crate::persist::has_problems(&self.data_dir) {
            self.shared.app_events.emit(AppEvent::NoticesChanged);
        }
        result
    }

    /// Delivers `AppEvent`s until the sink returns `false` or `unsubscribe_app`.
    pub fn subscribe_app(&self, sink: Box<dyn Fn(&AppEvent) -> bool + Send + Sync>) -> u64 {
        self.shared.app_events.subscribe(sink)
    }

    pub fn unsubscribe_app(&self, id: u64) {
        self.shared.app_events.unsubscribe(id);
    }

    /// Attaches to a Terminal tab of the Session (a shell in its Workspace Folder, started if none runs):
    /// the replay buffer, then live output until the sink returns `false` or `terminal_detach`.
    pub fn terminal_attach(&self, session_id: &str, terminal_id: u32, cols: u16, rows: u16, sink: crate::terminal::TerminalSink) -> anyhow::Result<u64> {
        self.ensure_open()?;
        let folder = PathBuf::from(self.session(session_id)?.meta().folder);
        self.terminals.attach(session_id, terminal_id, &folder, cols, rows, sink)
    }

    pub fn terminal_detach(&self, session_id: &str, terminal_id: u32, id: u64) {
        self.terminals.detach(session_id, terminal_id, id);
    }

    async fn execute_inner(&self, cmd: Command) -> anyhow::Result<CommandResult> {
        match cmd {
            Command::TakeNotices => {
                Ok(CommandResult::Notices { notices: crate::persist::take_problems(&self.data_dir).iter().map(crate::persist::Problem::notice).collect() })
            }
            Command::ListAgents => self.cmd_list_agents(),
            Command::ListRegistry { refresh } => self.cmd_list_registry(refresh).await,
            Command::InstallAgent { registry_id, allow_unverified } => self.cmd_install_agent(registry_id, allow_unverified).await,
            Command::RollbackAgent { agent_id } => self.cmd_rollback_agent(agent_id).await,
            Command::HoldAgentVersion { agent_id, hold } => self.cmd_hold_agent_version(agent_id, hold),
            Command::GetAgentUpdates => self.cmd_get_agent_updates(),
            Command::CheckAgentUpdates => self.cmd_check_agent_updates().await,
            Command::UpdateAgents { agent_ids, now } => self.cmd_update_agents(agent_ids, now),
            Command::DismissAgentUpdates { agent_ids } => self.cmd_dismiss_agent_updates(agent_ids),
            Command::SkipAgentVersion { agent_id, version, skip } => self.cmd_skip_agent_version(agent_id, version, skip),
            Command::SetAgentUpdatePrefs { prefs } => self.cmd_set_agent_update_prefs(prefs),
            Command::GetAgentSettings { agent_id } => self.cmd_get_agent_settings(agent_id).await,
            Command::SetAgentOptions { agent_id, values } => self.cmd_set_agent_options(agent_id, values).await,
            Command::SetAgentEnv { agent_id, env, secrets } => self.cmd_set_agent_env(agent_id, env, secrets).await,
            Command::ListAgentProcesses { agent_id } => self.cmd_list_agent_processes(agent_id).await,
            Command::RestartAgentProcesses { session_ids } => self.cmd_restart_agent_processes(session_ids).await,
            Command::ListAgentAccounts => self.cmd_list_agent_accounts().await,
            Command::SaveAgentAccount { agent_id, account } => self.cmd_save_agent_account(agent_id, account).await,
            Command::RemoveAgentAccount { agent_id, account_id } => self.cmd_remove_agent_account(agent_id, account_id).await,
            Command::SetDefaultAgentAccount { agent_id, account_id } => self.cmd_set_default_agent_account(agent_id, account_id).await,
            Command::SetAccountRules { agent_id, rules } => self.cmd_set_account_rules(agent_id, rules).await,
            Command::ResolveAgentAccount { agent_id, folder } => self.cmd_resolve_agent_account(agent_id, folder),
            Command::AddCustomAgent { name, command, args, env } => self.cmd_add_custom_agent(name, command, args, env),
            Command::RemoveAgent { agent_id } => self.cmd_remove_agent(agent_id),
            Command::Authenticate { session_id, method_id } => self.cmd_authenticate(session_id, method_id).await,
            Command::OpenAuthTerminal { session_id, method_id } => self.cmd_open_auth_terminal(session_id, method_id).await,
            Command::AuthInTerminal { session_id, thread_id, method_id } => self.cmd_auth_in_terminal(session_id, thread_id, method_id).await,
            Command::ListFrontends => self.cmd_list_frontends(),
            Command::ListSessions => self.cmd_list_sessions(),
            Command::CreateSession { folder, agent_id, frontend_id, title, branch, worktree, new_branch, pr, mcp_servers, task, account_id } => {
                self.cmd_create_session(folder, agent_id, frontend_id, title, branch, worktree, new_branch, pr, mcp_servers, task, account_id).await
            }
            Command::CreateQuickSession { agent_id, frontend_id, title, mcp_servers, account_id } => {
                self.cmd_create_quick_session(agent_id, frontend_id, title, mcp_servers, account_id).await
            }
            Command::Prompt { session_id, thread_id, text, attachments, comment_ids, voice_recording_ids } => {
                self.cmd_prompt(session_id, thread_id, text, attachments, comment_ids, voice_recording_ids).await
            }
            Command::AddComment { session_id, path, line, side, code, text } => self.cmd_add_comment(session_id, path, line, side, code, text),
            Command::EditComment { session_id, id, text } => self.cmd_edit_comment(session_id, id, text),
            Command::DeleteComment { session_id, id } => self.cmd_delete_comment(session_id, id),
            Command::ResolveComment { session_id, id } => self.cmd_resolve_comment(session_id, id),
            Command::ReadAttachment { session_id, path } => self.cmd_read_attachment(session_id, path),
            Command::ReadImageFile { path } => self.cmd_read_image_file(path),
            Command::Cancel { session_id, thread_id } => self.cmd_cancel(session_id, thread_id).await,
            Command::WarmUp { session_id } => self.cmd_warm_up(session_id),
            Command::ContinueWithSummary { session_id, thread_id, text, attachments } => {
                self.cmd_continue_with_summary(session_id, thread_id, text, attachments).await
            }
            Command::StartSideThread { session_id, seed, source, mode, anchor } => self.cmd_start_side_thread(session_id, seed, source, mode, anchor).await,
            Command::ResolveSideThread { session_id, thread_id, resolved } => self.cmd_resolve_side_thread(session_id, thread_id, resolved),
            Command::ListMcpServers => self.cmd_list_mcp_servers().await,
            Command::SaveMcpServer { server, secrets } => self.cmd_save_mcp_server(server, secrets).await,
            Command::RemoveMcpServer { server_id } => self.cmd_remove_mcp_server(server_id).await,
            Command::FrontendRead { session_id, path } => self.cmd_frontend_read(session_id, path).await,
            Command::PanelSourceRead { session_id, name } => self.cmd_panel_source_read(session_id, name).await,
            Command::PanelSourceWrite { session_id, name, content, base_hash } => self.cmd_panel_source_write(session_id, name, content, base_hash).await,
            Command::GetAppSetting { key } => self.cmd_get_app_setting(key),
            Command::SetAppSetting { key, value } => self.cmd_set_app_setting(key, value),
            Command::FetchJson { url } => self.cmd_fetch_json(url).await,
            Command::GetWorktreeDir => self.cmd_get_worktree_dir(),
            Command::SetWorktreeDir { dir } => self.cmd_set_worktree_dir(dir),
            Command::GetBranchPrefix => self.cmd_get_branch_prefix().await,
            Command::SetBranchPrefix { prefix } => self.cmd_set_branch_prefix(prefix),
            Command::GetEditor => self.cmd_get_editor(),
            Command::SetEditor { editor } => self.cmd_set_editor(editor),
            Command::ListInstructions => self.cmd_list_instructions(),
            Command::GetInstructions { scope } => self.cmd_get_instructions(scope),
            Command::SetInstructions { scope, text } => self.cmd_set_instructions(scope, text),
            Command::MoveInstructions { from, to } => self.cmd_move_instructions(from, to),
            Command::OpenInEditor { session_id, path, line } => self.cmd_open_in_editor(session_id, path, line).await,
            Command::OpenPanelSource { session_id, name } => self.cmd_open_panel_source(session_id, name).await,
            Command::ExportPlan { session_id, name, markdown, open_in_editor } => self.cmd_export_plan(session_id, name, markdown, open_in_editor).await,
            Command::ListSessionFiles { session_id } => self.cmd_list_session_files(session_id).await,
            Command::ReadSessionFile { session_id, path, start, end } => self.cmd_read_session_file(session_id, path, start, end).await,
            Command::ApproveSessionFile { session_id, path } => self.cmd_approve_session_file(session_id, path, true).await,
            Command::RevokeSessionFile { session_id, path } => self.cmd_approve_session_file(session_id, path, false).await,
            Command::GetState { session_id } => self.cmd_get_state(session_id),
            Command::PatchState { session_id, ops } => self.cmd_patch_state(session_id, ops),
            Command::ReportFrontendError { session_id, tool, item, message } => self.cmd_report_frontend_error(session_id, tool, item, message),
            Command::ClaimFrontendRequest { session_id, request_id } => self.cmd_claim_frontend_request(session_id, request_id),
            Command::AnswerFrontendRequest { session_id, request_id, answer } => self.cmd_answer_frontend_request(session_id, request_id, answer),
            Command::FrontendReadImage { session_id, path } => self.cmd_frontend_read_image(session_id, path),
            Command::EditPanel { session_id, item_id, title, icon } => self.cmd_edit_panel(session_id, item_id, title, icon),
            Command::DeletePanel { session_id, item_id } => self.cmd_delete_panel(session_id, item_id).await,
            Command::FrontendWrite { session_id, path, content, base_hash } => self.cmd_frontend_write(session_id, path, content, base_hash).await,
            Command::FrontendList { session_id, dir } => self.cmd_frontend_list(session_id, dir),
            Command::FrontendAddFiles { session_id, dir, files } => self.cmd_frontend_add_files(session_id, dir, files).await,
            Command::FrontendAddSourceFiles { session_id, dir, sources } => self.cmd_frontend_add_source_files(session_id, dir, sources).await,
            Command::FrontendCopyFiles { session_id, dir, from_session_id, paths } => {
                self.cmd_frontend_copy_files(session_id, dir, from_session_id, paths).await
            }
            Command::FrontendOpenFile { session_id, path } => self.cmd_frontend_open_file(session_id, path).await,
            Command::FrontendLinkPreview { session_id, url, fresh, image_dir } => self.cmd_frontend_link_preview(session_id, url, fresh, image_dir).await,
            Command::ListBranches { folder } => self.cmd_list_branches(folder).await,
            Command::FolderGitDiff { folder, from, to } => self.cmd_folder_git_diff(folder, from, to).await,
            Command::FolderGitLog { folder } => self.cmd_folder_git_log(folder).await,
            Command::FolderGitShowFile { folder, rev, path } => self.cmd_folder_git_show_file(folder, rev, path).await,
            Command::ListPullRequests { folder, filter } => self.cmd_list_pull_requests(folder, filter).await,
            Command::UpdateBranch { folder, branch } => self.cmd_update_branch(folder, branch).await,
            Command::BranchPr { session_id, refresh } => self.cmd_branch_pr(session_id, refresh).await,
            Command::LinearStatus { refresh } => self.cmd_linear_status(refresh).await,
            Command::LinearSetKey { key } => self.cmd_linear_set_key(key).await,
            Command::LinearClearKey => self.cmd_linear_clear_key().await,
            Command::LookupIssues { keys } => self.cmd_lookup_issues(keys).await,
            Command::SearchIssues { query } => self.cmd_search_issues(query).await,
            Command::GithubStatus => self.cmd_github_status().await,
            Command::SetSessionTitle { session_id, title } => self.cmd_set_session_title(session_id, title),
            Command::ResetSessionTitle { session_id } => self.cmd_reset_session_title(session_id),
            Command::MarkSessionSeen { session_id } => self.cmd_mark_session_seen(session_id),
            Command::ArchiveSession { session_id } => self.cmd_archive_session(session_id).await,
            Command::UnarchiveSession { session_id } => self.cmd_unarchive_session(session_id).await,
            Command::DeleteSession { session_id, force } => self.cmd_delete_session(session_id, force).await,
            Command::DiscardEmptySession { session_id } => self.cmd_discard_empty_session(session_id).await,
            Command::GitStatus { session_id } => self.cmd_git_status(session_id).await,
            Command::PrContext { session_id } => self.cmd_pr_context(session_id).await,
            Command::LookupPrs { session_id, refs } => self.cmd_lookup_prs(session_id, refs).await,
            Command::SearchPrs { session_id, repo, query } => self.cmd_search_prs(session_id, repo, query).await,
            Command::PrDetails { session_id, key } => self.cmd_pr_details(session_id, key).await,
            Command::GitDiff { session_id, from, to } => self.cmd_git_diff(session_id, from, to).await,
            Command::GitLog { session_id } => self.cmd_git_log(session_id).await,
            Command::ListTerminals { session_id } => self.cmd_list_terminals(session_id).await,
            Command::TerminalOpen { session_id } => self.cmd_terminal_open(session_id),
            Command::TerminalClose { session_id, terminal_id } => self.cmd_terminal_close(session_id, terminal_id),
            Command::TerminalInput { session_id, terminal_id, data } => self.cmd_terminal_input(session_id, terminal_id, data),
            Command::TerminalResize { session_id, terminal_id, cols, rows } => self.cmd_terminal_resize(session_id, terminal_id, cols, rows),
            Command::TerminalAck { session_id, terminal_id, bytes } => self.cmd_terminal_ack(session_id, terminal_id, bytes),
            Command::TerminalKill { session_id, terminal_id } => self.cmd_terminal_kill(session_id, terminal_id),
            Command::ListApps { session_id } => self.cmd_list_apps(session_id),
            Command::AppStart { session_id, app_id } => self.cmd_app_start(session_id, app_id).await,
            Command::AppStop { session_id, app_id } => self.cmd_app_stop(session_id, app_id).await,
            Command::AppRestart { session_id, app_id } => self.cmd_app_restart(session_id, app_id).await,
            Command::AppRemove { session_id, app_id } => self.cmd_app_remove(session_id, app_id).await,
            Command::AppLogRead { session_id, app_id, from } => self.cmd_app_log_read(session_id, app_id, from),
            Command::GitShowFile { session_id, rev, path } => self.cmd_git_show_file(session_id, rev, path).await,
            Command::GitCommit { session_id, message } => self.cmd_git_commit(session_id, message).await,
            Command::GitPush { session_id } => self.cmd_git_push(session_id).await,
            Command::ResolvePermission { session_id, request_id, option_id, global } => {
                self.cmd_resolve_permission(session_id, request_id, option_id, global).await
            }
            Command::ListPermissionRules => self.cmd_list_permission_rules(),
            Command::AddPermissionRule { rule } => self.cmd_add_permission_rule(rule),
            Command::RemovePermissionRule { rule_id } => self.cmd_remove_permission_rule(rule_id),
            Command::SetConfigOption { session_id, thread_id, config_id, value } => self.cmd_set_config_option(session_id, thread_id, config_id, value).await,
            Command::SetMode { session_id, thread_id, mode_id } => self.cmd_set_mode(session_id, thread_id, mode_id).await,
            Command::ListSharedArtifacts { query } => self.cmd_list_shared_artifacts(query).await,
            Command::SharedArtifactRead { id } => self.cmd_shared_artifact_read(id).await,
            Command::ShareArtifact { session_id, item_id } => self.cmd_share_artifact(session_id, item_id).await,
            Command::ShareMarkdown { session_id, markdown, title, origin } => self.cmd_share_markdown(session_id, markdown, title, origin),
            Command::AttachSharedArtifact { session_id, id } => self.cmd_attach_shared_artifact(session_id, id),
            Command::DetachSharedArtifact { session_id, id } => self.cmd_detach_shared_artifact(session_id, id),
            Command::RenameSharedArtifact { id, title, icon } => self.cmd_rename_shared_artifact(id, title, icon),
            Command::DeleteSharedArtifact { id } => self.cmd_delete_shared_artifact(id).await,
            Command::OpenSharedInEditor { id } => self.cmd_open_shared_in_editor(id).await,
            Command::PatchArtifactState { id, ops, session_id } => self.cmd_patch_artifact_state(id, ops, session_id),
            Command::ListTasks => self.cmd_list_tasks(),
            Command::ReadTask { id } => self.cmd_read_task(id),
            Command::CreateTask { title, body, parent_id, session_id, status, priority, due, upstream, deps, props } => {
                let new =
                    crate::tasks::NewTask { title, body: body.unwrap_or_default(), parent_id, status, priority, due, upstream, deps, props, origin: None };
                self.cmd_create_task(new, session_id)
            }
            Command::UpdateTask { id, patch, base_updated_ms } => self.cmd_update_task(id, patch, base_updated_ms),
            Command::MoveTask { id, parent_id, before } => self.cmd_move_task(id, parent_id, before),
            Command::DeleteTask { id } => self.cmd_delete_task(id),
            Command::AddTaskAssets { id, files } => self.cmd_add_task_assets(id, files).await,
            Command::RemoveTaskAsset { id, name } => self.cmd_remove_task_asset(id, name),
            Command::ReadTaskAsset { id, name } => self.cmd_read_task_asset(id, name).await,
            Command::ReadTranscriptSize { session_id } => self.cmd_read_transcript_size(session_id),
            Command::ReadNote { session_id } => self.cmd_read_note(session_id),
            Command::WriteNote { session_id, content, base_hash } => self.cmd_write_note(session_id, content, base_hash),
            Command::AddNoteImages { session_id, files } => self.cmd_add_note_images(session_id, files).await,
            Command::RemoveNoteImage { session_id, path } => self.cmd_remove_note_image(session_id, path),
            Command::Search { query, scopes, filters, limit, semantic } => self.cmd_search(query, scopes, filters, limit, semantic).await,
            Command::RebuildSearchIndex => self.cmd_rebuild_search_index(),
            Command::RemoveSemanticDownloads => self.cmd_remove_semantic_downloads().await,
            Command::VoiceStop { session_id, recording_id, actions, clock } => self.cmd_voice_stop(session_id, recording_id, actions, clock).await,
            Command::VoiceCancel { session_id, recording_id } => self.cmd_voice_end(session_id, recording_id, harness_voice::bundle::OutcomeState::Cancelled),
            Command::VoiceDiscard { session_id, recording_id } => self.cmd_voice_end(session_id, recording_id, harness_voice::bundle::OutcomeState::Discarded),
            Command::GetVoiceStatus => self.cmd_get_voice_status(),
            Command::RemoveVoiceDownloads => self.cmd_remove_voice_downloads().await,
        }
    }

    /// Fails once the Harness is closing (a subscribe in flight at quit must not read or append to a log after the flush).
    pub fn subscribe_session(&self, session_id: &str, from_seq: u64, sink: Box<dyn EventSink>) -> Result<SubscriptionId, String> {
        self.ensure_open().map_err(|e| format!("{e:#}"))?;
        let session = self.session(session_id).map_err(|e| e.to_string())?;
        session.log().subscribe(from_seq, sink).map_err(|e| format!("{e:#}"))
    }

    /// One page of a Session's log for a View that opens it (`SessionLog::read_page`, ADR 0029).
    pub fn read_log_page(&self, session_id: &str, from_seq: u64, to_seq: Option<u64>) -> Result<LogPage, String> {
        self.ensure_open().map_err(|e| format!("{e:#}"))?;
        let session = self.session(session_id).map_err(|e| e.to_string())?;
        session.log().read_page(from_seq, to_seq, crate::log::PAGE_EVENTS, crate::log::PAGE_BYTES).map_err(|e| format!("{e:#}"))
    }

    /// A snapshot of a Session's Events (no subscription, so it never counts as an open View).
    pub fn session_events(&self, session_id: &str) -> Result<Vec<Event>, String> {
        self.session(session_id).map_err(|e| e.to_string())?.log().events().map(|v| v.iter().map(|e| (**e).clone()).collect()).map_err(|e| format!("{e:#}"))
    }

    pub fn unsubscribe_session(&self, session_id: &str, sub: SubscriptionId) {
        if let Ok(s) = self.session(session_id) {
            s.log().unsubscribe(sub);
        }
    }

    pub(crate) fn session(&self, id: &str) -> anyhow::Result<Arc<Session>> {
        self.sessions.read().get(id).cloned().ok_or_else(|| crate::error::not_found(format!("unknown session {id}")))
    }

    fn agent(&self, id: &str) -> anyhow::Result<AgentInfo> {
        self.shared.agents.get(id).ok_or_else(|| crate::error::not_found(format!("unknown agent {id}")))
    }
}

/// Finds the Sessions' GitHub repos in the background; on a runtime when there is one (the app has none yet).
fn scan_repos(shared: &Arc<Shared>, folders: Vec<PathBuf>) {
    let shared = shared.clone();
    let scan = async move { shared.pr_refs.scan(folders).await };
    match tokio::runtime::Handle::try_current() {
        Ok(rt) => drop(rt.spawn(scan)),
        Err(_) => drop(std::thread::spawn(move || tokio::runtime::Builder::new_current_thread().enable_all().build().map(|rt| rt.block_on(scan)))),
    }
}
