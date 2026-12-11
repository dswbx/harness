//! Semantic search on the host side (ADR 0037 v2): follows the Search setting
//! (`AppSettingKey::Search`). On: install the helper and model (`search::install`), start the
//! helper (`search::helper`) and give it to the Search Index as its embedder. Off: drop the
//! embedder and stop the helper.
//!
//! One thread with its own small runtime does all of it, so installs never overlap and it works
//! before the app's runtime runs (the Harness is made outside of it). It also stops the helper
//! after 10 min idle. `Harness::shutdown` stops and joins it.

use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, RecvTimeoutError, sync_channel};
use std::sync::{Arc, Weak};
use std::time::Duration;

use parking_lot::Mutex;
use tokio::sync::watch;

use crate::api::{AppSettingKey, SearchSettings, SemanticState};
use crate::search::Embedder;
use crate::search::helper::{HelperConfig, HelperEmbedder};
use crate::search::install::{self, Pins};
use crate::session::Shared;

/// How often the thread looks whether the helper is idle.
const IDLE_CHECK: Duration = Duration::from_secs(60);

/// Where the embedder comes from.
pub enum SemanticBackend {
    /// Install and start the `harness-embed` helper.
    Helper,
    /// Use this embedder as is: no download, no process (tests).
    Fixed(Arc<dyn Embedder>),
}

#[derive(Debug, Clone, Copy, Default)]
struct Want {
    on: bool,
    /// Bumped by every save of the setting: a save with `on` while it failed tries again.
    generation: u64,
    stop: bool,
}

/// The running embedder.
enum Active {
    Helper(Arc<HelperEmbedder>),
    Fixed,
}

impl Active {
    fn stop(self) {
        if let Active::Helper(h) = self {
            h.close();
        }
    }
}

pub(crate) struct SemanticControl {
    shared: Weak<Shared>,
    data_dir: PathBuf,
    /// Whether the backend is `Fixed` (nothing to download).
    fixed: bool,
    want: watch::Sender<Want>,
    /// Held while the thread turns semantic search on or off, and while downloads are removed.
    ops: Arc<tokio::sync::Mutex<()>>,
    thread: Mutex<Option<(std::thread::JoinHandle<()>, Receiver<()>)>>,
}

/// Whether the saved Search setting turns semantic search on.
pub(crate) fn setting_on(data_dir: &Path) -> bool {
    crate::app_settings::load(data_dir, AppSettingKey::Search).is_some_and(|v| is_on(Some(&v)))
}

pub(crate) fn is_on(value: Option<&serde_json::Value>) -> bool {
    value.and_then(|v| serde_json::from_value::<SearchSettings>(v.clone()).ok()).is_some_and(|s| s.semantic)
}

impl SemanticControl {
    /// Starts the thread; with `on`, it turns semantic search on at once.
    pub(crate) fn start(shared: Weak<Shared>, data_dir: &Path, backend: SemanticBackend, on: bool) -> Self {
        let want = Want { on, generation: u64::from(on), stop: false };
        let (tx, rx) = watch::channel(want);
        let ops = Arc::new(tokio::sync::Mutex::new(()));
        let (done_tx, done_rx) = sync_channel::<()>(1);
        let (dir, o, sh) = (data_dir.to_owned(), ops.clone(), shared.clone());
        let fixed = matches!(backend, SemanticBackend::Fixed(_));
        let thread = std::thread::Builder::new()
            .name("search-semantic".into())
            .spawn(move || {
                run(sh, dir, backend, rx, o);
                drop(done_tx);
            })
            .map_err(|e| tracing::warn!("semantic search thread did not start: {e}"))
            .ok()
            .map(|h| (h, done_rx));
        Self { shared, data_dir: data_dir.to_owned(), fixed, want: tx, ops, thread: Mutex::new(thread) }
    }

    /// The Search setting was saved. Turning it on (or a save while it failed: Retry) shows
    /// `Downloading` (or `Loading` when everything is installed) before this returns, so the next
    /// read of the state never sees the `Off` or `Failed` from before; the thread takes over.
    pub(crate) fn apply(&self, on: bool) {
        if on
            && self.thread.lock().is_some()
            && let Some(sh) = self.shared.upgrade()
            && matches!(sh.search.semantic_progress(), SemanticState::Off | SemanticState::Failed { .. })
        {
            let state = if self.fixed || install::is_installed(&self.data_dir, &Pins::current()) {
                SemanticState::Loading
            } else {
                SemanticState::Downloading { done: 0, total: 0 }
            };
            sh.search.set_semantic_install(Some(state));
        }
        self.want.send_modify(|w| {
            w.on = on;
            w.generation += 1;
        });
    }

    /// Deletes the downloaded helper and model. Only while semantic search is off.
    pub(crate) async fn remove_downloads(&self) -> anyhow::Result<()> {
        anyhow::ensure!(!self.want.borrow().on, "turn semantic search off before removing its downloads");
        let _ops = self.ops.lock().await;
        anyhow::ensure!(!self.want.borrow().on, "turn semantic search off before removing its downloads");
        let dir = self.data_dir.clone();
        tokio::task::spawn_blocking(move || install::remove(&dir, install::MODEL_ID)).await?
    }

    /// Stops the thread and the helper; waits at most `timeout`. Blocking.
    pub(crate) fn shutdown(&self, timeout: Duration) {
        self.want.send_modify(|w| w.stop = true);
        let Some((handle, done)) = self.thread.lock().take() else { return };
        match done.recv_timeout(timeout) {
            Err(RecvTimeoutError::Disconnected) => {
                let _ = handle.join();
            }
            _ => tracing::warn!("semantic search thread did not stop within {timeout:?}"),
        }
    }
}

impl Drop for SemanticControl {
    fn drop(&mut self) {
        self.want.send_modify(|w| w.stop = true);
    }
}

fn run(shared: Weak<Shared>, data_dir: PathBuf, backend: SemanticBackend, mut rx: watch::Receiver<Want>, ops: Arc<tokio::sync::Mutex<()>>) {
    let rt = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(rt) => rt,
        Err(e) => {
            tracing::warn!("semantic search: no runtime: {e}");
            return;
        }
    };
    rt.block_on(async move {
        let mut active: Option<Active> = None;
        let mut done = 0;
        let mut open = true;
        while open {
            let want = *rx.borrow_and_update();
            if want.stop {
                break;
            }
            if want.generation != done {
                done = want.generation;
                let _ops = ops.lock().await;
                let Some(sh) = shared.upgrade() else { break };
                // Failed while running (the embed worker's error). Not the shown state: `apply`
                // may have replaced it already; an install that failed left `active` empty.
                let failed = active.is_some() && sh.search.embed_failed();
                if !want.on {
                    sh.search.set_embedder(None);
                    sh.search.set_semantic_install(None);
                    if let Some(a) = active.take() {
                        a.stop();
                    }
                } else if active.is_none() || failed {
                    if let Some(a) = active.take() {
                        sh.search.set_embedder(None);
                        a.stop();
                    }
                    drop(sh);
                    let enabling = enable(shared.clone(), &data_dir, &backend);
                    tokio::pin!(enabling);
                    // Another save that keeps it on does not restart the install.
                    let result = loop {
                        tokio::select! {
                            r = &mut enabling => break Some(r),
                            changed = rx.changed() => {
                                if changed.is_err() {
                                    open = false;
                                    break None;
                                }
                                let w = *rx.borrow();
                                if w.stop || !w.on {
                                    break None;
                                }
                                done = w.generation;
                            }
                        }
                    };
                    let Some(sh) = shared.upgrade() else { break };
                    match result {
                        Some(Ok(a)) => active = Some(a),
                        Some(Err(e)) => {
                            tracing::warn!("semantic search: {e:#}");
                            sh.search.set_semantic_install(Some(SemanticState::Failed { error: format!("{e:#}") }));
                        }
                        // Cancelled: the next round turns it off or stops.
                        None => sh.search.set_semantic_install(None),
                    }
                    continue;
                } else {
                    // Already on: drop a state `apply` showed.
                    sh.search.set_semantic_install(None);
                }
            }
            tokio::select! {
                changed = rx.changed() => open = changed.is_ok(),
                () = tokio::time::sleep(IDLE_CHECK) => {
                    if let Some(Active::Helper(h)) = &active {
                        h.stop_if_idle();
                    }
                }
            }
        }
        if let Some(a) = active.take() {
            a.stop();
        }
    });
    // Dropping the runtime would wait for a helper start or install step still in flight (up to
    // 30 s), past the shutdown deadline; left alone, it ends by itself and drops what it made.
    rt.shutdown_background();
}

/// Installs (if needed) and starts the embedder, then hands it to the index.
async fn enable(shared: Weak<Shared>, data_dir: &Path, backend: &SemanticBackend) -> anyhow::Result<Active> {
    let set = |state: Option<SemanticState>| {
        if let Some(sh) = shared.upgrade() {
            sh.search.set_semantic_install(state);
        }
    };
    let (embedder, active): (Arc<dyn Embedder>, Active) = match backend {
        SemanticBackend::Fixed(e) => {
            set(Some(SemanticState::Loading));
            (e.clone(), Active::Fixed)
        }
        SemanticBackend::Helper => {
            let pins = Pins::current();
            let weak = shared.clone();
            let installed = install::install(data_dir, &pins, move |done, total| {
                if let Some(sh) = weak.upgrade() {
                    sh.search.set_semantic_install(Some(SemanticState::Downloading { done, total }));
                }
            })
            .await?;
            set(Some(SemanticState::Loading));
            let cfg = HelperConfig { min_similarity: install::MIN_SIMILARITY, ..HelperConfig::new(&installed.helper, &installed.model_dir, &pins.model_id) };
            let helper = Arc::new(tokio::task::spawn_blocking(move || HelperEmbedder::start(cfg)).await??);
            (helper.clone(), Active::Helper(helper))
        }
    };
    let Some(sh) = shared.upgrade() else {
        active.stop();
        anyhow::bail!("the Harness is gone");
    };
    sh.search.set_embedder(Some(embedder));
    sh.search.set_semantic_install(None);
    Ok(active)
}
