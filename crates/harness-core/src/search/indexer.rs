//! The indexer thread: collects signals, waits for the writer to finish its lines, and reads
//! each changed source in batches of one transaction each.

use std::collections::{BTreeSet, VecDeque};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

use rusqlite::OptionalExtension;

use super::extract::{self, Kind, Op};
use super::index::{self, Doc};
use super::{Inner, Signal};
use crate::api::SessionId;

/// Quiet time after the last signal before reading, so a burst of lines is read in one batch.
/// `SessionLog`'s writer thread signals after each line is in the file.
const DEBOUNCE: Duration = Duration::from_millis(250);
/// Longest wait after the first signal of a burst, so a steady stream is still indexed.
const MAX_DELAY: Duration = Duration::from_secs(1);
/// Most lines and bytes of a log read in one transaction.
const BATCH_LINES: usize = 2000;
const BATCH_BYTES: u64 = 4 << 20;

/// A Session as the index needs it.
#[derive(Debug, Clone)]
pub struct SessionSource {
    pub id: SessionId,
    /// The Session Directory (`log.jsonl`, `panels/`).
    pub dir: PathBuf,
    pub title: String,
    pub folder: String,
    pub branch: Option<String>,
    pub agent: String,
    pub archived: bool,
    pub updated_ms: i64,
}

/// A Shared Artifact or Task and its version (`updated_ms`).
#[derive(Debug, Clone)]
pub struct FileSource {
    pub id: String,
    pub version: i64,
}

#[derive(Debug, Clone)]
pub struct FileDoc {
    pub title: String,
    pub body: String,
    pub ts_ms: i64,
}

/// Where the indexer reads Sessions, Shared Artifacts and Tasks (the Harness, or a test).
pub trait Sources: Send + Sync {
    /// All Sessions; `None` while they cannot be read (shutting down): nothing is dropped then.
    fn sessions(&self) -> Option<Vec<SessionSource>>;
    fn session(&self, id: &str) -> Option<SessionSource> {
        self.sessions()?.into_iter().find(|s| s.id == id)
    }
    fn shared(&self) -> Option<Vec<FileSource>>;
    fn shared_doc(&self, id: &str) -> Option<FileDoc>;
    fn tasks(&self) -> Option<Vec<FileSource>>;
    fn task_doc(&self, id: &str) -> Option<FileDoc>;
    /// Whether the Session runs a Turn now: its documents are embedded later (semantic search).
    fn busy(&self, _session_id: &str) -> bool {
        false
    }
}

#[derive(Default)]
struct Work {
    logs: BTreeSet<SessionId>,
    panels: BTreeSet<SessionId>,
    meta: BTreeSet<SessionId>,
    meta_all: bool,
    shared: bool,
    tasks: bool,
    first: Option<Instant>,
    last: Option<Instant>,
    /// The start-up (or rebuild) pass: Sessions left, newest first.
    catchup: VecDeque<SessionId>,
    /// Shared Artifacts and Tasks still to scan in the pass.
    catchup_files: bool,
}

impl Work {
    fn signalled(&self) -> bool {
        self.first.is_some()
    }

    fn mark(&mut self) {
        let now = Instant::now();
        self.first.get_or_insert(now);
        self.last = Some(now);
    }

    /// How long to wait for more signals: `None` forever.
    fn wait(&self) -> Option<Duration> {
        if let (Some(first), Some(last)) = (self.first, self.last) {
            let due = (last + DEBOUNCE).min(first + MAX_DELAY);
            return Some(due.saturating_duration_since(Instant::now()));
        }
        if !self.catchup.is_empty() || self.catchup_files {
            return Some(Duration::ZERO);
        }
        None
    }
}

/// A stored Session row: title, body, folder, archived, `ts_ms`.
type SessionRow = (String, String, Option<String>, bool, Option<i64>);

struct Indexer {
    inner: Arc<Inner>,
    sources: Arc<dyn Sources>,
    dir: PathBuf,
    work: Work,
}

pub(super) fn run(inner: Arc<Inner>, rx: Receiver<Signal>, sources: Arc<dyn Sources>, dir: PathBuf) {
    let mut ix = Indexer { inner, sources, dir, work: Work::default() };
    ix.check();
    ix.plan_catchup();
    loop {
        if ix.stopping() {
            break;
        }
        if ix.inner.rebuild.load(Ordering::SeqCst) {
            // Indexing before the flag is cleared, so the state never reads Ready in between.
            ix.inner.progress.indexing.store(true, Ordering::SeqCst);
            ix.inner.rebuild.store(false, Ordering::SeqCst);
            ix.rebuild();
        }
        let received = match ix.work.wait() {
            None => rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
            Some(d) if d.is_zero() => rx.try_recv().map_err(|e| match e {
                std::sync::mpsc::TryRecvError::Empty => RecvTimeoutError::Timeout,
                std::sync::mpsc::TryRecvError::Disconnected => RecvTimeoutError::Disconnected,
            }),
            Some(d) => rx.recv_timeout(d),
        };
        match received {
            Ok(signal) => {
                ix.take(signal);
                continue;
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
        ix.step();
        // New or changed documents may be pending for vectors now.
        ix.inner.semantic.wake();
    }
}

impl Indexer {
    fn stopping(&self) -> bool {
        self.inner.stop.load(Ordering::SeqCst)
    }

    fn take(&mut self, signal: Signal) {
        let w = &mut self.work;
        match signal {
            Signal::Log(id) => {
                w.logs.insert(id);
                w.mark();
            }
            Signal::Panels(id) => {
                w.panels.insert(id);
                w.mark();
            }
            Signal::Meta(None) => {
                w.meta_all = true;
                w.mark();
            }
            Signal::Meta(Some(id)) => {
                w.meta.insert(id);
                w.mark();
            }
            Signal::Shared => {
                w.shared = true;
                w.mark();
            }
            Signal::Tasks => {
                w.tasks = true;
                w.mark();
            }
            Signal::Wake => {}
            Signal::Flush(reply) => {
                self.flush();
                self.inner.semantic.wake();
                let _ = reply.send(());
            }
        }
    }

    /// Does the signalled work once it is due, else one batch of the start-up pass.
    fn step(&mut self) {
        if self.work.signalled() {
            self.signalled();
        } else if let Some(id) = self.work.catchup.pop_front() {
            match self.sources.session(&id) {
                Some(s) => match self.log_batch(&s) {
                    Ok(true) => self.work.catchup.push_front(id),
                    Ok(false) => {
                        self.guard(|ix| ix.panels(&s));
                        self.inner.progress.done.fetch_add(1, Ordering::SeqCst);
                    }
                    Err(e) => {
                        self.failed(e);
                        self.inner.progress.done.fetch_add(1, Ordering::SeqCst);
                    }
                },
                None => {
                    self.inner.progress.done.fetch_add(1, Ordering::SeqCst);
                }
            }
        } else if self.work.catchup_files {
            self.work.catchup_files = false;
            self.guard(Self::shared);
            self.guard(Self::tasks);
        }
        if self.work.catchup.is_empty() && !self.work.catchup_files {
            self.inner.progress.indexing.store(false, Ordering::SeqCst);
        }
    }

    fn signalled(&mut self) {
        let w = std::mem::take(&mut self.work);
        self.work.catchup = w.catchup;
        self.work.catchup_files = w.catchup_files;
        if w.meta_all {
            self.guard(|ix| ix.meta(None));
        } else {
            for id in &w.meta {
                self.guard(|ix| ix.meta(Some(id)));
            }
        }
        for id in w.logs.union(&w.panels) {
            if self.stopping() {
                return;
            }
            let Some(s) = self.sources.session(id) else { continue };
            if w.logs.contains(id) {
                self.log_to_end(&s);
            }
            self.guard(|ix| ix.panels(&s));
        }
        if w.shared {
            self.guard(Self::shared);
        }
        if w.tasks {
            self.guard(Self::tasks);
        }
    }

    /// Everything, now (tests): the signalled work, the rest of the start-up pass, and every
    /// Session's log, panels and meta, Shared Artifacts and Tasks.
    fn flush(&mut self) {
        self.work.first = Some(Instant::now());
        self.signalled();
        self.work.catchup.clear();
        self.work.catchup_files = false;
        self.guard(|ix| ix.meta(None));
        for s in self.sources.sessions().unwrap_or_default() {
            self.log_to_end(&s);
            self.guard(|ix| ix.panels(&s));
        }
        self.guard(Self::shared);
        self.guard(Self::tasks);
        // A title change seen in the logs just now.
        let meta = std::mem::take(&mut self.work.meta);
        for id in &meta {
            self.guard(|ix| ix.meta(Some(id)));
        }
        self.work.first = None;
        self.work.last = None;
        self.inner.progress.indexing.store(false, Ordering::SeqCst);
    }

    /// The start-up pass: every Session's log from where the index left it, newest first, then
    /// Shared Artifacts and Tasks.
    fn plan_catchup(&mut self) {
        let mut sessions = self.sources.sessions().unwrap_or_default();
        sessions.sort_by_key(|s| std::cmp::Reverse(s.updated_ms));
        let p = &self.inner.progress;
        p.total.store(u32::try_from(sessions.len()).unwrap_or(u32::MAX), Ordering::SeqCst);
        p.done.store(0, Ordering::SeqCst);
        p.indexing.store(true, Ordering::SeqCst);
        self.work.catchup = sessions.into_iter().map(|s| s.id).collect();
        self.work.catchup_files = true;
        self.work.meta_all = true;
        self.work.mark();
    }

    /// Checks the whole file once per start, here and not in `SearchIndex::open` (app start would
    /// wait for it). A damaged file is moved aside and a new one made; the pass then fills it.
    fn check(&mut self) {
        if !self.inner.open.load(Ordering::SeqCst) {
            return;
        }
        if let Err(e) = index::check(&self.dir) {
            tracing::warn!("search index is broken ({e:#}); moving it aside and rebuilding");
            self.replace_file();
        }
    }

    fn rebuild(&mut self) {
        let failed = match self.inner.store.lock().as_ref() {
            Some(conn) => index::recreate(conn).err(),
            None => Some(anyhow::anyhow!("the index is not open")),
        };
        if let Some(e) = failed {
            tracing::warn!("search index: rebuild failed ({e:#}); making a new file");
            self.replace_file();
        }
        self.plan_catchup();
    }

    /// Moves a broken file aside and opens a new one; readers open it again.
    fn replace_file(&mut self) {
        let mut store = self.inner.store.lock();
        *store = None;
        self.inner.open.store(false, Ordering::SeqCst);
        if let Err(e) = index::move_aside(&index::path(&self.dir)) {
            tracing::warn!("search index: moving the broken file aside: {e:#}");
        }
        *store = index::open(&self.dir).map_err(|e| tracing::warn!("search index could not be opened again: {e:#}")).ok();
        self.inner.open.store(store.is_some(), Ordering::SeqCst);
        self.inner.open_failed.store(store.is_none(), Ordering::SeqCst);
        self.inner.generation.fetch_add(1, Ordering::SeqCst);
    }

    /// Whether `forget` removed the Session. Call it under the `store` lock.
    fn forgotten(&self, id: &str) -> bool {
        self.inner.forgotten.lock().contains(id)
    }

    fn guard(&mut self, f: impl FnOnce(&mut Self) -> anyhow::Result<()>) {
        if let Err(e) = f(self) {
            self.failed(e);
        }
    }

    /// A failed write: logged; a broken database is moved aside and built again.
    fn failed(&mut self, e: anyhow::Error) {
        let broken = e
            .downcast_ref::<rusqlite::Error>()
            .and_then(rusqlite::Error::sqlite_error_code)
            .is_some_and(|c| matches!(c, rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase));
        tracing::warn!("search index: {e:#}");
        if broken {
            self.replace_file();
            self.plan_catchup();
        }
    }

    fn log_to_end(&mut self, s: &SessionSource) {
        loop {
            if self.stopping() {
                return;
            }
            match self.log_batch(s) {
                Ok(true) => {}
                Ok(false) => return,
                Err(e) => return self.failed(e),
            }
        }
    }

    /// Reads one batch of the Session's log from the stored offset. `true`: more is left.
    fn log_batch(&mut self, s: &SessionSource) -> anyhow::Result<bool> {
        let file = s.dir.join("log.jsonl");
        let Ok(len) = std::fs::metadata(&file).map(|m| m.len()) else { return Ok(false) };
        let mut store = self.inner.store.lock();
        let Some(conn) = store.as_mut() else { return Ok(false) };
        if self.forgotten(&s.id) {
            return Ok(false);
        }
        let mut src = index::source(conn, &s.id)?;
        let tx = conn.transaction()?;
        if len < src.byte_offset {
            // Replaced or restored: read again from the start.
            index::reset_log(&tx, &s.id)?;
            src = index::Source::default();
        }
        if len == src.byte_offset {
            index::commit(tx)?;
            return Ok(false);
        }
        let mut reader = BufReader::new(std::fs::File::open(&file)?);
        reader.seek(SeekFrom::Start(src.byte_offset))?;
        let (mut lines, mut bytes, mut line) = (0usize, 0u64, Vec::new());
        let mut title_changed = false;
        while lines < BATCH_LINES && bytes < BATCH_BYTES {
            line.clear();
            let n = reader.read_until(b'\n', &mut line)?;
            if n == 0 || line.last() != Some(&b'\n') {
                // The end, or a line the writer has not finished.
                break;
            }
            lines += 1;
            bytes += n as u64;
            let Some(ev) = crate::log::parse_event(&line) else { continue };
            src.indexed_seq = Some(ev.seq);
            match extract::feed(&mut src.runs, &ev) {
                Some(Op::New { kind, seq, thread_id, ts_ms, text }) => {
                    let key = index::message_key(&s.id, seq);
                    index::upsert(
                        &tx,
                        &Doc {
                            key: &key,
                            kind,
                            session_id: Some(&s.id),
                            thread_id: thread_id.as_deref(),
                            seq: Some(seq),
                            path: None,
                            ts_ms,
                            folder: Some(&s.folder),
                            archived: s.archived,
                            title: "",
                            body: &text,
                        },
                    )?;
                }
                Some(Op::Append { seq, text }) => index::append_body(&tx, &index::message_key(&s.id, seq), &text)?,
                Some(Op::TitleChanged) => title_changed = true,
                None => {}
            }
        }
        src.byte_offset += bytes;
        index::set_source(&tx, &s.id, &src)?;
        index::commit(tx)?;
        drop(store);
        if title_changed {
            self.work.meta.insert(s.id.clone());
            self.work.mark();
        }
        Ok(lines > 0 && src.byte_offset < len && (lines >= BATCH_LINES || bytes >= BATCH_BYTES))
    }

    /// Compares the Session's `panels/` files with what is indexed.
    fn panels(&mut self, s: &SessionSource) -> anyhow::Result<()> {
        let dir = s.dir.join(crate::panels::DIR);
        let mut found = Vec::new();
        list_panel_files(&dir, &dir, 0, &mut found);
        let prefix = index::panel_key(&s.id, "");
        let mut store = self.inner.store.lock();
        let Some(conn) = store.as_mut() else { return Ok(()) };
        if self.forgotten(&s.id) {
            return Ok(());
        }
        let mut gone: BTreeSet<String> = index::file_keys(conn, &prefix)?.into_iter().collect();
        let mut changed = Vec::new();
        for (name, path, mtime_ms, size) in found {
            let key = index::panel_key(&s.id, &name);
            gone.remove(&key);
            if index::file_version(conn, &key)? != Some((mtime_ms, size)) {
                changed.push((key, name, path, mtime_ms, size));
            }
        }
        if changed.is_empty() && gone.is_empty() {
            return Ok(());
        }
        let tx = conn.transaction()?;
        for key in &gone {
            index::delete_file(&tx, key)?;
        }
        for (key, name, path, mtime_ms, size) in changed {
            let text = read_capped(&path).and_then(|c| extract::panel_text(&name, &c)).unwrap_or_default();
            index::upsert(
                &tx,
                &Doc {
                    key: &key,
                    kind: Kind::Panel,
                    session_id: Some(&s.id),
                    thread_id: None,
                    seq: None,
                    path: Some(&name),
                    ts_ms: mtime_ms,
                    folder: Some(&s.folder),
                    archived: s.archived,
                    title: &name,
                    body: &text,
                },
            )?;
            index::set_file(&tx, &key, mtime_ms, size)?;
        }
        index::commit(tx)?;
        Ok(())
    }

    fn shared(&mut self) -> anyhow::Result<()> {
        let Some(list) = self.sources.shared() else { return Ok(()) };
        let sources = self.sources.clone();
        self.files(Kind::SharedArtifact, "a:", index::shared_key, list, |id| sources.shared_doc(id))
    }

    fn tasks(&mut self) -> anyhow::Result<()> {
        let Some(list) = self.sources.tasks() else { return Ok(()) };
        let sources = self.sources.clone();
        self.files(Kind::Task, "t:", index::task_key, list, |id| sources.task_doc(id))
    }

    /// Shared Artifacts or Tasks: changed versions read again, gone ones removed.
    fn files(
        &mut self,
        kind: Kind,
        prefix: &str,
        key_of: fn(&str) -> String,
        list: Vec<FileSource>,
        doc: impl Fn(&str) -> Option<FileDoc>,
    ) -> anyhow::Result<()> {
        let (mut gone, changed): (BTreeSet<String>, Vec<FileSource>) = {
            let store = self.inner.store.lock();
            let Some(conn) = store.as_ref() else { return Ok(()) };
            let gone: BTreeSet<String> = index::file_keys(conn, prefix)?.into_iter().collect();
            let mut changed = Vec::new();
            for f in &list {
                if index::file_version(conn, &key_of(&f.id))? != Some((f.version, 0)) {
                    changed.push(f.clone());
                }
            }
            (gone, changed)
        };
        for f in &list {
            gone.remove(&key_of(&f.id));
        }
        if changed.is_empty() && gone.is_empty() {
            return Ok(());
        }
        // Read outside the lock: these are file reads.
        let docs: Vec<(FileSource, Option<FileDoc>)> = changed.into_iter().map(|f| (f.clone(), doc(&f.id))).collect();
        let mut store = self.inner.store.lock();
        let Some(conn) = store.as_mut() else { return Ok(()) };
        let tx = conn.transaction()?;
        for key in &gone {
            index::delete_file(&tx, key)?;
        }
        for (f, d) in docs {
            let key = key_of(&f.id);
            let Some(d) = d else {
                index::delete_file(&tx, &key)?;
                continue;
            };
            let body = extract::cap(&d.body);
            index::upsert(
                &tx,
                &Doc {
                    key: &key,
                    kind,
                    session_id: None,
                    thread_id: None,
                    seq: None,
                    path: Some(&f.id),
                    ts_ms: d.ts_ms,
                    folder: None,
                    archived: false,
                    title: &d.title,
                    body,
                },
            )?;
            index::set_file(&tx, &key, f.version, 0)?;
        }
        index::commit(tx)?;
        Ok(())
    }

    /// Session rows (title, folder name, branch, Agent) and the `folder`/`archived` columns of all
    /// the Session's rows. `None`: every Session, and Sessions that are gone lose their rows.
    fn meta(&mut self, only: Option<&SessionId>) -> anyhow::Result<()> {
        let found = match only {
            Some(id) => self.sources.session(id).map(|s| vec![s]),
            None => self.sources.sessions(),
        };
        let Some(mut all) = found else { return Ok(()) };
        let mut store = self.inner.store.lock();
        let Some(conn) = store.as_mut() else { return Ok(()) };
        // Deleted since `all` was read: no rows again (and dropped below when `only` is `None`).
        all.retain(|s| !self.forgotten(&s.id));
        let tx = conn.transaction()?;
        for s in all.iter().filter(|s| only.is_none_or(|id| *id == s.id)) {
            let key = index::session_key(&s.id);
            let folder_name = Path::new(&s.folder).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            let body = [folder_name.as_str(), s.branch.as_deref().unwrap_or(""), s.agent.as_str()]
                .iter()
                .filter(|x| !x.is_empty())
                .copied()
                .collect::<Vec<_>>()
                .join(" ");
            let row: Option<SessionRow> = tx
                .query_row("SELECT title, body, folder, archived, ts_ms FROM docs WHERE key = ?1", [&key], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
                })
                .optional()?;
            let same = row.as_ref().is_some_and(|(t, b, f, a, _)| *t == s.title && *b == body && f.as_deref() == Some(s.folder.as_str()) && *a == s.archived);
            if same {
                if row.as_ref().is_some_and(|r| r.4 != Some(s.updated_ms)) {
                    tx.execute("UPDATE docs SET ts_ms = ?2 WHERE key = ?1", rusqlite::params![key, s.updated_ms])?;
                }
                continue;
            }
            index::upsert(
                &tx,
                &Doc {
                    key: &key,
                    kind: Kind::Session,
                    session_id: Some(&s.id),
                    thread_id: None,
                    seq: None,
                    path: None,
                    ts_ms: s.updated_ms,
                    folder: Some(&s.folder),
                    archived: s.archived,
                    title: &s.title,
                    body: &body,
                },
            )?;
            tx.execute(
                "UPDATE docs SET archived = ?2, folder = ?3 WHERE session_id = ?1 AND (archived <> ?2 OR folder IS NOT ?3)",
                rusqlite::params![s.id, s.archived, s.folder],
            )?;
        }
        if only.is_none() {
            let live: BTreeSet<&str> = all.iter().map(|s| s.id.as_str()).collect();
            let indexed: Vec<String> = {
                let mut stmt = tx.prepare("SELECT DISTINCT session_id FROM docs WHERE session_id IS NOT NULL UNION SELECT session_id FROM sources")?;
                stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?
            };
            for id in indexed.iter().filter(|id| !live.contains(id.as_str())) {
                index::forget(&tx, id)?;
            }
        }
        index::commit(tx)?;
        Ok(())
    }
}

/// Source files (`.md`, `.html`, `.json`) under `dir`: name relative to `root`, path, mtime, size.
/// Symbolic links are not followed.
fn list_panel_files(root: &Path, dir: &Path, depth: usize, out: &mut Vec<(String, PathBuf, i64, i64)>) {
    if depth > 8 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else { continue };
        if meta.is_dir() {
            list_panel_files(root, &path, depth + 1, out);
            continue;
        }
        if !meta.is_file() {
            continue;
        }
        let Ok(rel) = path.strip_prefix(root) else { continue };
        let name = rel.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/");
        if crate::panels::check_name(&name).is_err() {
            continue;
        }
        let mtime_ms = meta.modified().ok().and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as i64);
        out.push((name, path, mtime_ms, meta.len() as i64));
    }
}

/// The first `MAX_FILE_BYTES` of a file as text.
fn read_capped(path: &Path) -> Option<String> {
    let mut buf = Vec::new();
    std::fs::File::open(path).ok()?.take(extract::MAX_FILE_BYTES as u64).read_to_end(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}
