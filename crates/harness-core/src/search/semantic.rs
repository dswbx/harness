//! The embed worker (semantic search, v2): its own thread turns pending documents
//! (`embed_pending`) into chunk vectors with the `Embedder` the host set, in small batches with
//! low priority.
//!
//! One batch: under the store lock, read up to `BATCH` chunk texts of the newest pending
//! documents (not changed in the last `settle` time, not in a Session with a Turn running; the
//! progress (`Embedding`) leaves those out too);
//! release the lock and embed; lock again and store, in one transaction, the documents whose
//! version did not change meanwhile. After a batch that took `t`, the worker waits `max(t,
//! 200 ms)`, so it uses at most about half of one core. A document changed while it was embedded
//! stays pending and is embedded again.

use std::collections::{HashSet, VecDeque};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, SyncSender};
use std::time::{Duration, Instant};

use parking_lot::Mutex;

use super::embed::Embedder;
use super::index;
use super::{Inner, Sources};
use crate::api::SemanticState;

/// Most chunk texts in one `passages` call.
pub const BATCH: usize = 16;
/// Default quiet time after a document's last change before it is embedded: a streamed message
/// is embedded once, when it is done.
pub const SETTLE: Duration = Duration::from_secs(5);
/// Shortest wait after a batch.
const MIN_PAUSE: Duration = Duration::from_millis(200);
/// Wait when nothing can be done now (only busy Sessions are pending): a wake ends it sooner.
const IDLE_POLL: Duration = Duration::from_secs(10);
/// Wait after the embedder failed, before it is tried again (or a wake).
const RETRY: Duration = Duration::from_secs(30);
/// Query vectors kept.
const QUERY_CACHE: usize = 16;

#[derive(Default)]
struct Status {
    /// Whether `done` and `total` were counted since the embedder was set.
    counted: bool,
    done: u32,
    total: u32,
    error: Option<String>,
}

/// A query vector: (model id, text, vector).
type CachedQuery = (String, String, Arc<[f32]>);

/// What the index and the embed worker share about semantic search.
pub(crate) struct Semantic {
    embedder: Mutex<Option<Arc<dyn Embedder>>>,
    /// Set by the host while it installs or loads the embedder (`Downloading`, `Loading`,
    /// `Failed`): shown instead of the worker's state.
    install: Mutex<Option<SemanticState>>,
    status: Mutex<Status>,
    settle_ms: AtomicU64,
    wake: SyncSender<()>,
    /// The last query vectors: (model id, text, vector), newest last.
    queries: Mutex<VecDeque<CachedQuery>>,
}

impl Semantic {
    pub(crate) fn new(wake: SyncSender<()>) -> Self {
        Self {
            embedder: Mutex::new(None),
            install: Mutex::new(None),
            status: Mutex::new(Status::default()),
            settle_ms: AtomicU64::new(SETTLE.as_millis() as u64),
            wake,
            queries: Mutex::new(VecDeque::new()),
        }
    }

    pub(crate) fn wake(&self) {
        let _ = self.wake.try_send(());
    }

    pub(crate) fn embedder(&self) -> Option<Arc<dyn Embedder>> {
        self.embedder.lock().clone()
    }

    pub(crate) fn set_embedder(&self, embedder: Option<Arc<dyn Embedder>>) {
        *self.embedder.lock() = embedder;
        *self.status.lock() = Status::default();
        self.queries.lock().clear();
        self.wake();
    }

    pub(crate) fn set_install(&self, state: Option<SemanticState>) {
        *self.install.lock() = state;
    }

    pub(crate) fn set_settle(&self, settle: Duration) {
        self.settle_ms.store(settle.as_millis() as u64, Ordering::SeqCst);
        self.wake();
    }

    pub(crate) fn state(&self) -> SemanticState {
        if let Some(s) = self.install.lock().clone() {
            return s;
        }
        if self.embedder.lock().is_none() {
            return SemanticState::Off;
        }
        let s = self.status.lock();
        match &s.error {
            Some(error) => SemanticState::Failed { error: error.clone() },
            None if !s.counted || s.done < s.total => SemanticState::Embedding { done: s.done, total: s.total },
            None => SemanticState::Ready,
        }
    }

    /// The query's vector, from the cache or the embedder.
    pub(crate) fn query_vector(&self, embedder: &dyn Embedder, text: &str) -> anyhow::Result<Arc<[f32]>> {
        let model = embedder.model_id();
        {
            let mut cache = self.queries.lock();
            if let Some(i) = cache.iter().position(|(m, t, _)| m == model && t == text) {
                let hit = cache.remove(i).map(|e| e.2);
                if let Some(v) = hit {
                    cache.push_back((model.to_owned(), text.to_owned(), v.clone()));
                    return Ok(v);
                }
            }
        }
        let v: Arc<[f32]> = embedder.query(text)?.into();
        let mut cache = self.queries.lock();
        cache.push_back((model.to_owned(), text.to_owned(), v.clone()));
        while cache.len() > QUERY_CACHE {
            cache.pop_front();
        }
        Ok(v)
    }

    fn counted(&self, (done, total): (u32, u32)) {
        let mut s = self.status.lock();
        s.counted = true;
        s.done = done;
        s.total = total;
    }

    pub(crate) fn embed_failed(&self) -> bool {
        self.status.lock().error.is_some()
    }

    fn failed(&self, error: Option<String>) {
        self.status.lock().error = error;
    }
}

enum Step {
    /// A batch was stored; `texts` chunks were embedded in `took`.
    Embedded {
        took: Duration,
        texts: usize,
    },
    /// Nothing to do now; wait at most this long (`None`: until woken).
    Idle(Option<Duration>),
    Stopped,
}

pub(super) fn run(inner: Arc<Inner>, rx: Receiver<()>, sources: Arc<dyn Sources>) {
    loop {
        if inner.stop.load(Ordering::SeqCst) {
            return;
        }
        let Some(embedder) = inner.semantic.embedder() else {
            if rx.recv().is_err() {
                return;
            }
            continue;
        };
        let wait = match step(&inner, embedder.as_ref(), sources.as_ref()) {
            Ok(Step::Embedded { took, texts }) => {
                inner.semantic.failed(None);
                // A batch of empty documents only (no model work) needs no pause.
                if texts > 0 {
                    pause(&inner, &rx, took.max(MIN_PAUSE));
                }
                continue;
            }
            Ok(Step::Idle(due)) => due.unwrap_or(IDLE_POLL),
            Ok(Step::Stopped) => return,
            Err(e) => {
                tracing::warn!("search embed: {e:#}");
                inner.semantic.failed(Some(format!("{e:#}")));
                RETRY
            }
        };
        match rx.recv_timeout(wait) {
            Ok(()) | Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return,
        }
    }
}

/// Waits `d`, ending early only to stop.
fn pause(inner: &Inner, rx: &Receiver<()>, d: Duration) {
    let until = Instant::now() + d;
    while !inner.stop.load(Ordering::SeqCst) {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return;
        }
        if let Err(RecvTimeoutError::Disconnected) = rx.recv_timeout(left) {
            return;
        }
    }
}

/// One batch: read, embed, store.
fn step(inner: &Inner, embedder: &dyn Embedder, sources: &dyn Sources) -> anyhow::Result<Step> {
    let settle = inner.semantic.settle_ms.load(Ordering::SeqCst) as i64;
    let cutoff = crate::log::now_ms() - settle;
    // The Sessions with pending documents, then which of them run a Turn: asked without the store
    // lock (the host may hold its own locks while it waits for the store's).
    let sessions: Vec<String> = {
        let mut store = inner.store.lock();
        let Some(conn) = store.as_mut() else { return Ok(Step::Idle(None)) };
        if index::set_embed_model(conn, embedder.model_id())? {
            tracing::info!("search embed: vectors of model {} from now on", embedder.model_id());
        }
        let mut stmt = conn.prepare_cached(
            "SELECT DISTINCT d.session_id FROM embed_pending p JOIN docs d ON d.id = p.doc_id WHERE p.changed_ms <= ?1 AND d.session_id IS NOT NULL",
        )?;
        stmt.query_map([cutoff], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?
    };
    let busy: HashSet<String> = sessions.into_iter().filter(|s| sources.busy(s)).collect();
    let batch = {
        let mut store = inner.store.lock();
        let Some(conn) = store.as_mut() else { return Ok(Step::Idle(None)) };
        let batch = index::pending_batch(conn, cutoff, &busy, BATCH)?;
        if batch.is_empty() {
            inner.semantic.counted(index::embed_counts(conn, cutoff, &busy)?);
            let due = index::next_settled(conn, cutoff)?.map(|ms| Duration::from_millis((ms - cutoff).max(1) as u64));
            return Ok(Step::Idle(due));
        }
        batch
    };
    let started = Instant::now();
    let texts: Vec<&str> = batch.iter().flat_map(|p| p.chunks.iter().map(|c| c.text.as_str())).collect();
    let mut vectors: Vec<Vec<f32>> = Vec::with_capacity(texts.len());
    for group in texts.chunks(BATCH) {
        if inner.stop.load(Ordering::SeqCst) {
            return Ok(Step::Stopped);
        }
        let v = embedder.passages(group)?;
        anyhow::ensure!(v.len() == group.len(), "the embedder returned {} vectors for {} texts", v.len(), group.len());
        vectors.extend(v);
    }
    let took = started.elapsed();
    let mut store = inner.store.lock();
    let Some(conn) = store.as_mut() else { return Ok(Step::Idle(None)) };
    let tx = conn.transaction()?;
    let mut at = 0;
    for p in &batch {
        let n = p.chunks.len();
        index::store_chunks(&tx, p.doc_id, p.version, p.hash, embedder.model_id(), &p.chunks, &vectors[at..at + n])?;
        at += n;
    }
    index::commit(tx)?;
    // A new cutoff: a document changed during the batch counts once it has settled.
    let cutoff = crate::log::now_ms() - settle;
    inner.semantic.counted(index::embed_counts(conn, cutoff, &busy)?);
    Ok(Step::Embedded { took, texts: texts.len() })
}
