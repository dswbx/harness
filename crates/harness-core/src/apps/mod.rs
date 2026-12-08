//! Apps (ADR 0035): processes the Harness runs for a Session, each bound to a port and shown
//! through a reverse proxy. Definitions are Session Log Events (`AppDefined`); what runs is kept
//! here, in memory, keyed by Session and App id, like Terminals. Nothing survives the Harness:
//! `stop_everything` ends every App at quit, the supervisor (`app-run`) when the Harness dies,
//! and `sweep` what a crashed run left.

mod logs;
pub(crate) use logs::strip_ansi;
mod proxy;
mod run;
pub mod supervisor;

use parking_lot::Mutex;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use crate::api::{AppDef, AppEvent, AppInfo, AppLogLine, AppLogSource, AppState, SessionId};

/// How long `AppLogChanged` waits to bundle new lines.
const LOG_DEBOUNCE: Duration = Duration::from_millis(200);

type Emit = Arc<dyn Fn(AppEvent) + Send + Sync>;

/// What the Harness passes on to its Apps.
pub struct Config {
    /// `<data dir>/run/apps/`: one file per running App, for `sweep`.
    pub run_dir: PathBuf,
    /// Command and args of the supervisor (`harness app-run`); `None` runs `sh -c` directly.
    pub runner: Option<(String, Vec<String>)>,
    /// How long an App may take to listen before it is `Failed`.
    pub ready_timeout: Duration,
}

/// The running Apps of all Sessions.
#[derive(Clone)]
pub struct Apps {
    inner: Arc<Inner>,
}

struct Inner {
    apps: Mutex<HashMap<(SessionId, String), Arc<App>>>,
    /// Sessions being archived or deleted: no App of theirs starts. Locked before `apps`.
    closed: Mutex<HashSet<SessionId>>,
    emit: Emit,
    config: Config,
}

/// One App's live state.
pub(crate) struct App {
    session_id: SessionId,
    id: String,
    st: Mutex<run::St>,
    logs: Mutex<logs::Logs>,
    log_pending: Arc<AtomicBool>,
    emit: Emit,
}

impl App {
    fn info(&self) -> AppInfo {
        let st = self.st.lock();
        let url = (st.state == AppState::Running).then(|| st.proxy_port.map(|p| format!("http://localhost:{p}/"))).flatten();
        AppInfo { id: self.id.clone(), state: st.state.clone(), url, app_port: st.app_port, proxy_port: st.proxy_port }
    }

    pub(crate) fn app_port(&self) -> Option<u16> {
        self.st.lock().app_port
    }

    /// Adds a log line; `AppLogChanged` follows within `LOG_DEBOUNCE`.
    pub(crate) fn log(&self, source: AppLogSource, text: &str) {
        self.logs.lock().push(source, text);
        if self.log_pending.swap(true, Ordering::SeqCst) {
            return;
        }
        let event = AppEvent::AppLogChanged { session_id: self.session_id.clone(), app_id: self.id.clone() };
        match tokio::runtime::Handle::try_current() {
            Ok(rt) => {
                let (emit, pending) = (self.emit.clone(), self.log_pending.clone());
                drop(rt.spawn(async move {
                    tokio::time::sleep(LOG_DEBOUNCE).await;
                    pending.store(false, Ordering::SeqCst);
                    emit(event);
                }));
            }
            Err(_) => {
                self.log_pending.store(false, Ordering::SeqCst);
                (self.emit)(event);
            }
        }
    }

    fn changed(&self) {
        (self.emit)(AppEvent::AppsChanged { session_id: self.session_id.clone() });
    }
}

impl Apps {
    /// `emit` sends `AppsChanged` and `AppLogChanged`. Ends what a crashed run left, in the background (`sweep`).
    pub fn new(config: Config, emit: impl Fn(AppEvent) + Send + Sync + 'static) -> Self {
        let sweep = run::sweep(run::left_over(&config.run_dir));
        match tokio::runtime::Handle::try_current() {
            Ok(rt) => drop(rt.spawn(sweep)),
            Err(_) => drop(std::thread::spawn(move || tokio::runtime::Builder::new_current_thread().enable_all().build().map(|rt| rt.block_on(sweep)))),
        }
        Self { inner: Arc::new(Inner { apps: Default::default(), closed: Default::default(), emit: Arc::new(emit), config }) }
    }

    fn get(&self, session_id: &str, id: &str) -> Option<Arc<App>> {
        self.inner.apps.lock().get(&(session_id.to_owned(), id.to_owned())).cloned()
    }

    /// The App's entry, added when missing; an error once the Session is closed (`stop_session`).
    fn get_or_add(&self, session_id: &str, id: &str) -> anyhow::Result<Arc<App>> {
        let closed = self.inner.closed.lock();
        anyhow::ensure!(!closed.contains(session_id), crate::error::conflict("the Session is being archived or deleted"));
        Ok(self
            .inner
            .apps
            .lock()
            .entry((session_id.to_owned(), id.to_owned()))
            .or_insert_with(|| {
                Arc::new(App {
                    session_id: session_id.to_owned(),
                    id: id.to_owned(),
                    st: Default::default(),
                    logs: Default::default(),
                    log_pending: Default::default(),
                    emit: self.inner.emit.clone(),
                })
            })
            .clone())
    }

    /// The state of each defined App, in the order of `defs`.
    pub fn list(&self, session_id: &str, defs: &[AppDef]) -> Vec<AppInfo> {
        defs.iter().map(|d| self.info(session_id, &d.id)).collect()
    }

    pub fn info(&self, session_id: &str, id: &str) -> AppInfo {
        match self.get(session_id, id) {
            Some(app) => app.info(),
            None => AppInfo { id: id.to_owned(), state: AppState::Stopped, url: None, app_port: None, proxy_port: None },
        }
    }

    /// Starts the App in `folder` (a no-op while it starts or runs). Returns at once; the state
    /// moves to `Running`, `Failed` or `Exited` in the background (`AppsChanged`).
    pub async fn start(&self, session_id: &str, def: &AppDef, folder: &std::path::Path) -> anyhow::Result<AppInfo> {
        let app = self.get_or_add(session_id, &def.id)?;
        run::start(&self.inner.config, &app, def, folder).await?;
        // Closed while it started: `stop_session` may have run before this run began.
        if self.inner.closed.lock().contains(session_id) {
            run::stop(&self.inner.config, &app, run::GRACE).await;
            anyhow::bail!(crate::error::conflict("the Session is being archived or deleted"));
        }
        Ok(app.info())
    }

    /// Stops the App's process group (SIGTERM, then SIGKILL after 3 s) and its proxy.
    pub async fn stop(&self, session_id: &str, id: &str) {
        if let Some(app) = self.get(session_id, id) {
            run::stop(&self.inner.config, &app, run::GRACE).await;
        }
    }

    /// Stops the App and forgets it (its log too).
    pub async fn remove(&self, session_id: &str, id: &str) {
        self.stop(session_id, id).await;
        self.inner.apps.lock().remove(&(session_id.to_owned(), id.to_owned()));
    }

    /// Stops every App of the Session (archive, delete) and starts none of its Apps until
    /// `open_session`. Whether this call closed it (it was open).
    pub async fn stop_session(&self, session_id: &str) -> bool {
        let closed = self.inner.closed.lock().insert(session_id.to_owned());
        let apps: Vec<Arc<App>> = self.inner.apps.lock().values().filter(|a| a.session_id == session_id).cloned().collect();
        futures_util::future::join_all(apps.iter().map(|a| run::stop(&self.inner.config, a, run::GRACE))).await;
        closed
    }

    /// Starts the Session's Apps again after `stop_session` (unarchive, or an archive or delete that failed).
    pub fn open_session(&self, session_id: &str) {
        self.inner.closed.lock().remove(session_id);
    }

    /// Forgets the Apps of a deleted Session, logs too; `stop_session` stopped them. The id stays in
    /// `closed`: a start that looked the Session up before the delete must still be refused.
    pub fn forget_session(&self, session_id: &str) {
        self.inner.apps.lock().retain(|(s, _), _| s != session_id);
    }

    /// Stops every App (Harness shutdown); SIGKILL after `grace` at most.
    pub async fn stop_everything(&self, grace: Duration) {
        let apps: Vec<Arc<App>> = self.inner.apps.lock().values().cloned().collect();
        futures_util::future::join_all(apps.iter().map(|a| run::stop(&self.inner.config, a, grace.min(run::GRACE)))).await;
    }

    /// Waits until the App is no longer `Starting`, at most `timeout`.
    pub async fn settled(&self, session_id: &str, id: &str, timeout: Duration) -> AppInfo {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            let info = self.info(session_id, id);
            if info.state != AppState::Starting || tokio::time::Instant::now() >= deadline {
                return info;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    /// Live search (ADR 0037): log lines of Apps that start or run now that hold every needle, at
    /// most `cap` per App. `(session id, app id, match)`.
    pub fn search(&self, needles: &[String], cap: usize) -> Vec<(SessionId, String, crate::search::live::LiveMatch)> {
        let apps: Vec<Arc<App>> = self.inner.apps.lock().values().cloned().collect();
        let mut out = Vec::new();
        for app in apps {
            if !matches!(app.st.lock().state, AppState::Starting | AppState::Running) {
                continue;
            }
            let lines: Vec<String> = app.logs.lock().read(0).0.into_iter().map(|l| l.text).collect();
            out.extend(crate::search::live::scan(&lines, needles, cap).into_iter().map(|m| (app.session_id.clone(), app.id.clone(), m)));
        }
        out
    }

    /// Log lines with `seq >= from`, and the next cursor.
    pub fn read_log(&self, session_id: &str, id: &str, from: u64) -> (Vec<AppLogLine>, u64) {
        self.get(session_id, id).map_or((vec![], 0), |a| a.logs.lock().read(from))
    }

    /// The last `n` log lines, of `source` only when given.
    pub fn log_tail(&self, session_id: &str, id: &str, n: usize, source: Option<AppLogSource>) -> Vec<AppLogLine> {
        self.get(session_id, id).map_or_else(Vec::new, |a| a.logs.lock().tail(n, source))
    }

    /// Whether `port` is the proxy of an App that runs now (for the adapter's link handling).
    pub fn is_proxy_port(&self, port: u16) -> bool {
        self.inner.apps.lock().values().any(|a| {
            let st = a.st.lock();
            st.proxy.is_some() && st.proxy_port == Some(port)
        })
    }
}
