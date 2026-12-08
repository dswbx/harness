//! The Search Index (ADR 0037): a cache of the Session Logs and the files beside them in
//! `<data dir>/search/index.sqlite` (SQLite FTS5), never a second source of truth. Deleting the
//! folder or `RebuildSearchIndex` gives the same hits once it has caught up again.
//!
//! One indexer thread tails each `log.jsonl` from its own offset (`sources`), so the log writer
//! only sends a signal (`Notifier`, never waits: a full queue drops it, and the next signal or
//! the start-up pass catches up). Panels, Shared Artifacts and Tasks are compared by modification
//! time against `files`. Queries use their own connection beside the writer (WAL).
//!
//! Semantic search (v2): a second thread (`semantic`) embeds chunks of the documents (`chunk`)
//! with the `Embedder` the host sets (`set_embedder`) and stores their vectors in the same file.
//! A query in semantic mode merges the full-text and the vector top hits (`query`).

pub mod chunk;
pub mod embed;
pub mod extract;
pub mod helper;
pub(crate) mod index;
mod indexer;
pub mod install;
pub mod live;
pub mod query;
mod semantic;

pub use embed::{Embedder, FakeEmbedder};
pub use indexer::{FileDoc, FileSource, SessionSource, Sources};

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, SyncSender, sync_channel};
use std::time::Duration;

use parking_lot::Mutex;
use rusqlite::Connection;

use crate::api::{IndexState, SearchCount, SearchFilters, SearchHit, SearchScope, SemanticState, SessionId};

/// The folder in the data dir.
pub const DIR: &str = "search";
/// Signals the indexer may have queued before new ones are dropped.
const QUEUE: usize = 1024;

pub(crate) enum Signal {
    Log(SessionId),
    Panels(SessionId),
    /// Session titles, folders, branches, archive state: one Session, or all (and drop the gone ones).
    Meta(Option<SessionId>),
    Shared,
    Tasks,
    /// Look at the flags (`stop`, `rebuild`).
    Wake,
    /// Index everything now, then answer (tests).
    Flush(SyncSender<()>),
}

/// Tells the indexer that a Session's log grew. Cheap and never blocks.
#[derive(Clone)]
pub struct Notifier {
    tx: SyncSender<Signal>,
}

impl Notifier {
    pub fn log(&self, session_id: &str) {
        let _ = self.tx.try_send(Signal::Log(session_id.to_owned()));
    }

    pub(crate) fn send(&self, signal: Signal) {
        let _ = self.tx.try_send(signal);
    }

    /// A notifier and the signals it sends (tests).
    #[cfg(test)]
    pub(crate) fn channel() -> (Self, Receiver<Signal>) {
        let (tx, rx) = sync_channel(QUEUE);
        (Self { tx }, rx)
    }
}

#[derive(Default)]
pub(crate) struct Progress {
    indexing: AtomicBool,
    done: AtomicU32,
    total: AtomicU32,
}

/// What the indexer thread and the index share.
pub(crate) struct Inner {
    /// The writer connection; `None` when the index could not be opened (search then finds nothing).
    store: Mutex<Option<Connection>>,
    /// Whether `store` is `Some`: queries read it without waiting for the writer's lock.
    open: AtomicBool,
    /// Whether the last open of the file failed (not set while the indexer swaps the file).
    open_failed: AtomicBool,
    /// Sessions removed by `forget`. Changed and read under the `store` lock, so the indexer never
    /// writes rows again for a Session deleted after it read its sources.
    forgotten: Mutex<HashSet<SessionId>>,
    progress: Progress,
    stop: AtomicBool,
    rebuild: AtomicBool,
    /// Bumped when the file is replaced (moved aside): readers open it again.
    generation: AtomicU64,
    semantic: semantic::Semantic,
}

/// A thread of the index and a channel that closes when it ends.
type Worker = (std::thread::JoinHandle<()>, Receiver<()>);

pub struct SearchIndex {
    dir: PathBuf,
    tx: SyncSender<Signal>,
    inner: Arc<Inner>,
    rx: Mutex<Option<Receiver<Signal>>>,
    /// The indexer thread.
    thread: Mutex<Option<Worker>>,
    /// The embed worker (semantic search) and its wake signals until it starts.
    embed_rx: Mutex<Option<Receiver<()>>>,
    embed_thread: Mutex<Option<Worker>>,
    reader: Mutex<Option<(u64, Connection)>>,
}

impl SearchIndex {
    /// Opens (or makes) the index in `<data_dir>/search/`. Never fails: an index that cannot be
    /// opened at all leaves search empty, and nothing else depends on it.
    pub fn open(data_dir: &Path) -> Self {
        Self::with_queue(data_dir, QUEUE)
    }

    fn with_queue(data_dir: &Path, queue: usize) -> Self {
        let dir = data_dir.join(DIR);
        let store = match index::open(&dir) {
            Ok(c) => Some(c),
            Err(e) => {
                tracing::warn!("search index {} could not be opened: {e:#}", dir.display());
                None
            }
        };
        let (tx, rx) = sync_channel(queue);
        let (wake_tx, wake_rx) = sync_channel(1);
        let inner = Arc::new(Inner {
            open: AtomicBool::new(store.is_some()),
            open_failed: AtomicBool::new(store.is_none()),
            forgotten: Mutex::new(HashSet::new()),
            store: Mutex::new(store),
            progress: Progress::default(),
            stop: AtomicBool::new(false),
            rebuild: AtomicBool::new(false),
            generation: AtomicU64::new(0),
            semantic: semantic::Semantic::new(wake_tx),
        });
        inner.progress.indexing.store(true, Ordering::SeqCst);
        Self {
            dir,
            tx,
            inner,
            rx: Mutex::new(Some(rx)),
            thread: Mutex::new(None),
            embed_rx: Mutex::new(Some(wake_rx)),
            embed_thread: Mutex::new(None),
            reader: Mutex::new(None),
        }
    }

    pub fn notifier(&self) -> Notifier {
        Notifier { tx: self.tx.clone() }
    }

    /// Starts the indexer thread (once): the start-up pass, then signals. Also starts the embed
    /// worker, which waits for an embedder (`set_embedder`).
    pub fn start(&self, sources: Arc<dyn Sources>) {
        let Some(rx) = self.rx.lock().take() else { return };
        let (inner, dir, embed_sources) = (self.inner.clone(), self.dir.clone(), sources.clone());
        *self.thread.lock() = spawn("search-index", move || indexer::run(inner, rx, sources, dir));
        if let Some(rx) = self.embed_rx.lock().take() {
            let inner = self.inner.clone();
            *self.embed_thread.lock() = spawn("search-embed", move || semantic::run(inner, rx, embed_sources));
        }
    }

    /// Sets the embedder for semantic search, or drops it (`None`: vectors stay stored; semantic
    /// queries then find by full text only). An embedder of another model makes every vector
    /// again.
    pub fn set_embedder(&self, embedder: Option<Arc<dyn Embedder>>) {
        self.inner.semantic.set_embedder(embedder);
    }

    /// What the host knows that the index cannot (`Downloading`, `Loading`, `Failed` while the
    /// helper or model is installed or started): shown by `semantic_progress` while set. `None`
    /// shows the index's own state again.
    pub fn set_semantic_install(&self, state: Option<SemanticState>) {
        self.inner.semantic.set_install(state);
    }

    /// Semantic search state: the host's install state if set, else `Off` without an embedder,
    /// `Failed` after the embedder failed or while the index is not open (nothing to embed into),
    /// `Embedding` while documents are pending, `Ready`.
    pub fn semantic_progress(&self) -> SemanticState {
        match self.inner.semantic.state() {
            SemanticState::Embedding { .. } if self.inner.open_failed.load(Ordering::SeqCst) => {
                SemanticState::Failed { error: "the search index could not be opened".into() }
            }
            state => state,
        }
    }

    /// Whether the embed worker's last batch failed (the embedder's own error, not the host's
    /// install state).
    pub fn embed_failed(&self) -> bool {
        self.inner.semantic.embed_failed()
    }

    /// Tells the embed worker to look for work now (a Turn ended: its Session is not busy anymore).
    pub fn wake_embed(&self) {
        self.inner.semantic.wake();
    }

    /// Quiet time after a document's last change before it is embedded (default 5 s).
    pub fn set_embed_settle(&self, settle: Duration) {
        self.inner.semantic.set_settle(settle);
    }

    pub fn state(&self) -> IndexState {
        let p = &self.inner.progress;
        // A requested rebuild counts as indexing until the indexer has started it.
        if p.indexing.load(Ordering::SeqCst) || self.inner.rebuild.load(Ordering::SeqCst) {
            IndexState::Indexing { done: p.done.load(Ordering::SeqCst), total: p.total.load(Ordering::SeqCst) }
        } else {
            IndexState::Ready
        }
    }

    /// Runs a query on what is indexed now. `semantic`: also by meaning, when an embedder is set
    /// (else full text only). Blocking (SQLite, the embedder): call off the async runtime.
    pub fn query(
        &self,
        text: &str,
        scopes: &[SearchScope],
        filters: &SearchFilters,
        limit: Option<u32>,
        semantic: bool,
    ) -> anyhow::Result<(Vec<SearchHit>, Vec<SearchCount>)> {
        let fts = query::fts_query(text);
        let kinds = query::kinds(scopes);
        if kinds.is_empty() || !self.inner.open.load(Ordering::SeqCst) {
            return Ok((Vec::new(), Vec::new()));
        }
        // The query's vector before the reader is locked: the embedder may take a while.
        let embedder = if semantic && !text.trim().is_empty() { self.inner.semantic.embedder() } else { None };
        let vector = embedder.and_then(|e| match self.inner.semantic.query_vector(e.as_ref(), text.trim()) {
            Ok(v) => Some((e.model_id().to_owned(), v, e.min_similarity())),
            Err(err) => {
                // A busy or slow helper: this query finds by full text only.
                tracing::debug!("search: query vector: {err:#}");
                None
            }
        });
        if fts.is_none() && vector.is_none() {
            return Ok((Vec::new(), Vec::new()));
        }
        let generation = self.inner.generation.load(Ordering::SeqCst);
        let mut reader = self.reader.lock();
        if reader.as_ref().is_none_or(|(g, _)| *g != generation) {
            *reader = Some((generation, index::open_reader(&self.dir)?));
        }
        let Some((_, conn)) = reader.as_ref() else { return Ok((Vec::new(), Vec::new())) };
        let vector = vector.as_ref().map(|(m, v, min)| (m.as_str(), &v[..], *min));
        let result = query::run(conn, text, fts.as_deref(), vector, &kinds, filters, limit.unwrap_or(query::DEFAULT_LIMIT), crate::log::now_ms());
        if result.is_err() {
            // A reader that went bad (file replaced under it) is opened again next time.
            *reader = None;
        }
        Ok(result?)
    }

    /// Removes every row of a deleted Session now, under the writer's lock.
    pub fn forget(&self, session_id: &str) {
        let mut store = self.inner.store.lock();
        self.inner.forgotten.lock().insert(session_id.to_owned());
        let Some(conn) = store.as_mut() else { return };
        let result = conn.transaction().and_then(|tx| {
            index::forget(&tx, session_id)?;
            index::commit(tx)
        });
        if let Err(e) = result {
            tracing::warn!("search index: forgetting {session_id}: {e}");
        }
    }

    /// Drops the index and builds it again in the background.
    pub fn rebuild(&self) {
        // The state says Indexing from now on, not Ready until the indexer starts the pass.
        let p = &self.inner.progress;
        p.done.store(0, Ordering::SeqCst);
        p.total.store(0, Ordering::SeqCst);
        self.inner.rebuild.store(true, Ordering::SeqCst);
        p.indexing.store(true, Ordering::SeqCst);
        let _ = self.tx.try_send(Signal::Wake);
    }

    /// Indexes everything there is now and returns when done (false: not within `timeout`, or
    /// the indexer does not run). For tests.
    pub fn flush(&self, timeout: Duration) -> bool {
        if !self.is_running() {
            return false;
        }
        let (reply, rx) = sync_channel(1);
        if self.tx.send(Signal::Flush(reply)).is_err() {
            return false;
        }
        rx.recv_timeout(timeout).is_ok()
    }

    /// Whether the indexer thread runs.
    pub fn is_running(&self) -> bool {
        self.thread.lock().as_ref().is_some_and(|(h, _)| !h.is_finished())
    }

    /// Whether the embed worker runs.
    pub fn is_embedding_running(&self) -> bool {
        self.embed_thread.lock().as_ref().is_some_and(|(h, _)| !h.is_finished())
    }

    /// Stops the indexer thread and the embed worker: the indexer ends after the batch it is in
    /// (each batch is one transaction), the embed worker after the `passages` call it is in (its
    /// batch is not stored). Both are joined, waiting at most `timeout` in all. Blocking.
    pub fn shutdown(&self, timeout: Duration) {
        self.inner.stop.store(true, Ordering::SeqCst);
        let _ = self.tx.try_send(Signal::Wake);
        self.inner.semantic.wake();
        let until = std::time::Instant::now() + timeout;
        for (name, worker) in [("search indexer", self.thread.lock().take()), ("search embed worker", self.embed_thread.lock().take())] {
            let Some((handle, done)) = worker else { continue };
            match done.recv_timeout(until.saturating_duration_since(std::time::Instant::now())) {
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                    let _ = handle.join();
                }
                _ => tracing::warn!("{name} did not stop within {timeout:?}"),
            }
        }
    }
}

/// Starts a named thread that closes the returned channel when it ends.
fn spawn(name: &str, f: impl FnOnce() + Send + 'static) -> Option<Worker> {
    let (done_tx, done_rx) = sync_channel::<()>(1);
    let spawned = std::thread::Builder::new().name(name.into()).spawn(move || {
        f();
        drop(done_tx);
    });
    match spawned {
        Ok(h) => Some((h, done_rx)),
        Err(e) => {
            tracing::warn!("{name} did not start: {e}");
            None
        }
    }
}

impl Drop for SearchIndex {
    fn drop(&mut self) {
        self.inner.stop.store(true, Ordering::SeqCst);
        let _ = self.tx.try_send(Signal::Wake);
        self.inner.semantic.wake();
    }
}

#[cfg(test)]
mod tests;
