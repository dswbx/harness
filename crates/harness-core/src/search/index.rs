//! The index database: schema, open (with rebuild on a version change and move-aside when
//! broken) and the writes the indexer makes.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OptionalExtension, Transaction, params};

use super::chunk::{self, Chunk};
use super::extract::{self, Kind};

/// A different value in `meta` (newer or older build) drops and rebuilds the index. No migrations:
/// the index is a cache.
/// 3: U+0001 and U+0002 (the query's hit markers) are removed from stored text.
/// 4: `chunks` and `embed_pending` (semantic search, v2).
/// 5: `embed_pending.ts_ms` and its index (the embed worker's order).
pub const SCHEMA_VERSION: &str = "5";
/// Larger pages than the 4 KiB default: message rows (about 1 KB of text each) waste less space.
const PAGE_SIZE: i64 = 8192;
pub const FILE: &str = "index.sqlite";

const SCHEMA: &str = r#"
CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE sources(session_id TEXT PRIMARY KEY, byte_offset INTEGER NOT NULL, indexed_seq INTEGER, open_runs TEXT);
CREATE TABLE files(key TEXT PRIMARY KEY, mtime_ms INTEGER, size INTEGER);
CREATE TABLE docs(id INTEGER PRIMARY KEY, key TEXT UNIQUE NOT NULL, kind TEXT NOT NULL,
  session_id TEXT, thread_id TEXT, seq INTEGER, path TEXT, ts_ms INTEGER,
  folder TEXT, archived INTEGER NOT NULL DEFAULT 0, title TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '');
CREATE INDEX docs_session ON docs(session_id, kind);
CREATE VIRTUAL TABLE docs_fts USING fts5(title, body, content='docs', content_rowid='id',
  tokenize="unicode61 remove_diacritics 2", prefix='3');
-- Rows written in the open transaction and not yet in docs_fts: `commit` adds them in one
-- statement. FTS5 flushes its pending terms into a new segment at the start of every statement
-- in a transaction, so one docs_fts write per row made one small segment (and merges) per row.
CREATE TABLE fts_pending(id INTEGER PRIMARY KEY);
CREATE TRIGGER docs_ai AFTER INSERT ON docs BEGIN
  INSERT OR IGNORE INTO fts_pending(id) VALUES (new.id);
END;
CREATE TRIGGER docs_ad AFTER DELETE ON docs BEGIN
  INSERT INTO docs_fts(docs_fts, rowid, title, body) SELECT 'delete', old.id, old.title, old.body
    WHERE NOT EXISTS (SELECT 1 FROM fts_pending WHERE id = old.id);
  DELETE FROM fts_pending WHERE id = old.id;
END;
CREATE TRIGGER docs_au AFTER UPDATE OF title, body ON docs WHEN NOT EXISTS (SELECT 1 FROM fts_pending WHERE id = old.id) BEGIN
  INSERT INTO docs_fts(docs_fts, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
  INSERT INTO fts_pending(id) VALUES (new.id);
END;
-- Semantic search (v2). A chunk is `docs.body[start..end]` (bytes) and its vector (`model`'s
-- little-endian f32 values). Old chunks of a changed document stay until its new ones are stored.
CREATE TABLE chunks(id INTEGER PRIMARY KEY, doc_id INTEGER NOT NULL, ord INTEGER NOT NULL,
  start INTEGER NOT NULL, "end" INTEGER NOT NULL, model TEXT NOT NULL, vec BLOB NOT NULL, UNIQUE(doc_id, ord));
-- Documents to embed (again). `version` goes up with each change: the embed worker stores its
-- vectors only if the version is still the one it read. `ts_ms` is the document's (kept in step
-- by a trigger): the worker takes the newest first through `embed_pending_order`.
CREATE TABLE embed_pending(doc_id INTEGER PRIMARY KEY, version INTEGER NOT NULL, changed_ms INTEGER NOT NULL, ts_ms INTEGER);
CREATE INDEX embed_pending_order ON embed_pending(ts_ms, doc_id);
CREATE TRIGGER docs_embed_ai AFTER INSERT ON docs WHEN new.kind IN (EMBEDDABLE) BEGIN
  INSERT INTO embed_pending(doc_id, version, changed_ms, ts_ms) VALUES (new.id, 1, NOW_MS, new.ts_ms)
    ON CONFLICT(doc_id) DO UPDATE SET version = version + 1, changed_ms = excluded.changed_ms, ts_ms = excluded.ts_ms;
END;
CREATE TRIGGER docs_embed_au AFTER UPDATE OF title, body ON docs
  WHEN new.kind IN (EMBEDDABLE) AND (old.title IS NOT new.title OR old.body IS NOT new.body) BEGIN
  INSERT INTO embed_pending(doc_id, version, changed_ms, ts_ms) VALUES (new.id, 1, NOW_MS, new.ts_ms)
    ON CONFLICT(doc_id) DO UPDATE SET version = version + 1, changed_ms = excluded.changed_ms, ts_ms = excluded.ts_ms;
END;
CREATE TRIGGER docs_embed_ts AFTER UPDATE OF ts_ms ON docs WHEN old.ts_ms IS NOT new.ts_ms BEGIN
  UPDATE embed_pending SET ts_ms = new.ts_ms WHERE doc_id = new.id;
END;
CREATE TRIGGER docs_embed_ad AFTER DELETE ON docs BEGIN
  DELETE FROM chunks WHERE doc_id = old.id;
  DELETE FROM embed_pending WHERE doc_id = old.id;
END;
"#;

/// The current time in ms, in SQL.
const NOW_MS: &str = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";

const DROP: &str = r#"
DROP TRIGGER IF EXISTS docs_ai; DROP TRIGGER IF EXISTS docs_ad; DROP TRIGGER IF EXISTS docs_au;
DROP TRIGGER IF EXISTS docs_embed_ai; DROP TRIGGER IF EXISTS docs_embed_au; DROP TRIGGER IF EXISTS docs_embed_ad; DROP TRIGGER IF EXISTS docs_embed_ts;
DROP TABLE IF EXISTS chunks; DROP TABLE IF EXISTS embed_pending; DROP TABLE IF EXISTS docs_fts; DROP TABLE IF EXISTS fts_pending; DROP TABLE IF EXISTS docs; DROP TABLE IF EXISTS files;
DROP TABLE IF EXISTS sources; DROP TABLE IF EXISTS meta;
"#;

pub fn path(dir: &Path) -> PathBuf {
    dir.join(FILE)
}

pub fn session_key(session_id: &str) -> String {
    format!("s:{session_id}")
}

pub fn message_key(session_id: &str, seq: u64) -> String {
    format!("m:{session_id}:{seq}")
}

pub fn panel_key(session_id: &str, name: &str) -> String {
    format!("p:{session_id}/{name}")
}

pub fn shared_key(id: &str) -> String {
    format!("a:{id}")
}

pub fn task_key(id: &str) -> String {
    format!("t:{id}")
}

/// Opens the index in `dir` (made when missing) for writing. A file that does not open is moved
/// aside (`index.sqlite.broken-<ts>`, one kept) and a new one made. A schema of another version
/// is dropped and made again. It reads only the header and `meta`: the whole file is checked
/// later, off the launch path (`check`).
pub fn open(dir: &Path) -> anyhow::Result<Connection> {
    std::fs::create_dir_all(dir)?;
    let file = path(dir);
    match try_open(&file) {
        Ok(c) => Ok(c),
        Err(e) => {
            tracing::warn!("search index {} is broken ({e:#}); moving it aside and rebuilding", file.display());
            move_aside(&file)?;
            try_open(&file)
        }
    }
}

fn try_open(file: &Path) -> anyhow::Result<Connection> {
    let existed = file.exists();
    let conn = Connection::open(file)?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    // Only takes effect on a new file (before WAL mode is set).
    conn.pragma_update(None, "page_size", PAGE_SIZE)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    // A large batch grows the WAL past the checkpoint size: cut it back after the checkpoint.
    conn.pragma_update(None, "journal_size_limit", 4 << 20)?;
    // 8 MB page cache (negative: KiB).
    conn.pragma_update(None, "cache_size", -8192)?;
    let version: Option<String> = conn.query_row("SELECT value FROM meta WHERE key = 'schema_version'", [], |r| r.get(0)).optional().unwrap_or(None);
    if version.as_deref() != Some(SCHEMA_VERSION) {
        if existed {
            // Another version: start from a new file (frees the old pages, takes the page size).
            drop(conn);
            remove(file);
            anyhow::ensure!(!file.exists(), "could not remove {}", file.display());
            return try_open(file);
        }
        recreate(&conn)?;
    }
    Ok(conn)
}

/// Removes the index file and its WAL files.
fn remove(file: &Path) {
    let name = file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let _ = std::fs::remove_file(file);
    for ext in ["-wal", "-shm"] {
        let _ = std::fs::remove_file(file.with_file_name(format!("{name}{ext}")));
    }
}

/// Runs `quick_check` over the whole index in `dir` on a connection of its own (it reads every
/// page: slow on a large file, so never on the launch path). An error when the file is damaged.
pub fn check(dir: &Path) -> anyhow::Result<()> {
    let conn = Connection::open(path(dir))?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    conn.pragma_update(None, "query_only", true)?;
    let check: String = conn.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
    anyhow::ensure!(check == "ok", "quick_check: {check}");
    Ok(())
}

/// A connection for queries beside the writer (WAL lets them run at the same time).
pub fn open_reader(dir: &Path) -> anyhow::Result<Connection> {
    let conn = Connection::open(path(dir))?;
    conn.busy_timeout(std::time::Duration::from_secs(2))?;
    conn.pragma_update(None, "cache_size", -8192)?;
    // Reads through a memory map: no copy into the page cache per query. The file is only ever
    // renamed or removed, never truncated, under a reader.
    conn.pragma_update(None, "mmap_size", 256i64 << 20)?;
    conn.pragma_update(None, "query_only", true)?;
    Ok(conn)
}

/// Drops every table and makes the schema again, in one transaction.
pub fn recreate(conn: &Connection) -> anyhow::Result<()> {
    let schema = SCHEMA.replace("EMBEDDABLE", &super::chunk::embeddable_sql()).replace("NOW_MS", NOW_MS);
    conn.execute_batch(&format!("BEGIN; {DROP} {schema} INSERT INTO meta(key, value) VALUES ('schema_version', '{SCHEMA_VERSION}'); COMMIT;"))?;
    Ok(())
}

/// Renames a broken index to `index.sqlite.broken-<ts>` (removing an older copy) and removes its
/// WAL files.
pub fn move_aside(file: &Path) -> anyhow::Result<()> {
    let name = file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let prefix = format!("{name}.broken-");
    if let Some(dir) = file.parent() {
        for entry in std::fs::read_dir(dir)?.flatten() {
            if entry.file_name().to_string_lossy().starts_with(&prefix) {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    if file.exists() {
        std::fs::rename(file, file.with_file_name(format!("{prefix}{}", crate::log::now_ms())))?;
    }
    for ext in ["-wal", "-shm"] {
        let _ = std::fs::remove_file(file.with_file_name(format!("{name}{ext}")));
    }
    Ok(())
}

/// One document row.
pub struct Doc<'a> {
    pub key: &'a str,
    pub kind: Kind,
    pub session_id: Option<&'a str>,
    pub thread_id: Option<&'a str>,
    pub seq: Option<u64>,
    pub path: Option<&'a str>,
    pub ts_ms: i64,
    pub folder: Option<&'a str>,
    pub archived: bool,
    pub title: &'a str,
    pub body: &'a str,
}

/// Adds the rows written in `tx` to docs_fts, then commits. Every write transaction ends here.
pub fn commit(tx: Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(
        "INSERT INTO docs_fts(rowid, title, body) SELECT d.id, d.title, d.body FROM fts_pending p JOIN docs d ON d.id = p.id; DELETE FROM fts_pending;",
    )?;
    tx.commit()
}

pub fn upsert(tx: &Transaction, d: &Doc) -> rusqlite::Result<()> {
    tx.prepare_cached(
        "INSERT INTO docs(key, kind, session_id, thread_id, seq, path, ts_ms, folder, archived, title, body) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11) \
         ON CONFLICT(key) DO UPDATE SET kind = excluded.kind, session_id = excluded.session_id, thread_id = excluded.thread_id, seq = excluded.seq, \
         path = excluded.path, ts_ms = excluded.ts_ms, folder = excluded.folder, archived = excluded.archived, title = excluded.title, body = excluded.body",
    )?
    .execute(params![
        d.key,
        d.kind.as_str(),
        d.session_id,
        d.thread_id,
        d.seq.map(|s| s as i64),
        d.path,
        d.ts_ms,
        d.folder,
        d.archived,
        extract::clean(d.title),
        extract::clean(d.body)
    ])?;
    Ok(())
}

pub fn append_body(tx: &Transaction, key: &str, text: &str) -> rusqlite::Result<()> {
    tx.prepare_cached("UPDATE docs SET body = body || ?2 WHERE key = ?1")?.execute(params![key, extract::clean(text)])?;
    Ok(())
}

pub fn delete_doc(tx: &Transaction, key: &str) -> rusqlite::Result<()> {
    tx.prepare_cached("DELETE FROM docs WHERE key = ?1")?.execute([key])?;
    Ok(())
}

/// Where the indexer is in a Session's log.
#[derive(Debug, Default, Clone)]
pub struct Source {
    pub byte_offset: u64,
    pub indexed_seq: Option<u64>,
    pub runs: super::extract::Runs,
}

pub fn source(conn: &Connection, session_id: &str) -> rusqlite::Result<Source> {
    let row: Option<(i64, Option<i64>, Option<String>)> = conn
        .query_row("SELECT byte_offset, indexed_seq, open_runs FROM sources WHERE session_id = ?1", [session_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()?;
    Ok(row.map_or_else(Source::default, |(o, s, runs)| Source {
        byte_offset: o.max(0) as u64,
        indexed_seq: s.map(|s| s as u64),
        runs: runs.and_then(|r| serde_json::from_str(&r).ok()).unwrap_or_default(),
    }))
}

pub fn set_source(tx: &Transaction, session_id: &str, s: &Source) -> rusqlite::Result<()> {
    let runs = serde_json::to_string(&s.runs).unwrap_or_else(|_| "{}".into());
    tx.prepare_cached(
        "INSERT INTO sources(session_id, byte_offset, indexed_seq, open_runs) VALUES (?1, ?2, ?3, ?4) \
         ON CONFLICT(session_id) DO UPDATE SET byte_offset = excluded.byte_offset, indexed_seq = excluded.indexed_seq, open_runs = excluded.open_runs",
    )?
    .execute(params![session_id, s.byte_offset as i64, s.indexed_seq.map(|x| x as i64), runs])?;
    Ok(())
}

/// Removes a Session's message rows and read offset (its log was replaced: read again from 0).
pub fn reset_log(tx: &Transaction, session_id: &str) -> rusqlite::Result<()> {
    tx.execute("DELETE FROM docs WHERE session_id = ?1 AND kind IN ('user_message', 'agent_message')", [session_id])?;
    tx.execute("DELETE FROM sources WHERE session_id = ?1", [session_id])?;
    Ok(())
}

/// Removes everything of a Session.
pub fn forget(tx: &Transaction, session_id: &str) -> rusqlite::Result<()> {
    tx.execute("DELETE FROM docs WHERE session_id = ?1", [session_id])?;
    tx.execute("DELETE FROM sources WHERE session_id = ?1", [session_id])?;
    let prefix = panel_key(session_id, "");
    tx.execute("DELETE FROM files WHERE substr(key, 1, length(?1)) = ?1", [&prefix])?;
    Ok(())
}

/// `(mtime_ms, size)` stored for a file key.
pub fn file_version(conn: &Connection, key: &str) -> rusqlite::Result<Option<(i64, i64)>> {
    conn.prepare_cached("SELECT mtime_ms, size FROM files WHERE key = ?1")?.query_row([key], |r| Ok((r.get(0)?, r.get(1)?))).optional()
}

pub fn set_file(tx: &Transaction, key: &str, mtime_ms: i64, size: i64) -> rusqlite::Result<()> {
    tx.prepare_cached(
        "INSERT INTO files(key, mtime_ms, size) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET mtime_ms = excluded.mtime_ms, size = excluded.size",
    )?
    .execute(params![key, mtime_ms, size])?;
    Ok(())
}

/// File keys that start with `prefix`.
pub fn file_keys(conn: &Connection, prefix: &str) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn.prepare_cached("SELECT key FROM files WHERE substr(key, 1, length(?1)) = ?1")?;
    stmt.query_map([prefix], |r| r.get(0))?.collect()
}

pub fn delete_file(tx: &Transaction, key: &str) -> rusqlite::Result<()> {
    tx.prepare_cached("DELETE FROM files WHERE key = ?1")?.execute([key])?;
    delete_doc(tx, key)
}

/// A document waiting for vectors, with its chunks.
pub struct Pending {
    pub doc_id: i64,
    pub version: i64,
    /// `doc_hash` of the document as read: the id and version of a removed document come back.
    pub hash: u64,
    pub chunks: Vec<Chunk>,
}

const DOC_FOR_HASH: &str = "SELECT key, kind, title, path, body FROM docs WHERE id = ?1";

/// A document's key and text, hashed: the same only for the same document with the same text.
fn doc_hash(key: &str, kind: &str, title: &str, path: Option<&str>, body: &str) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    (key, kind, title, path, body).hash(&mut h);
    h.finish()
}

/// `doc_hash` of the stored document `doc_id`, if there is one.
pub fn stored_doc_hash(conn: &Connection, doc_id: i64) -> rusqlite::Result<Option<u64>> {
    conn.prepare_cached(DOC_FOR_HASH)?
        .query_row([doc_id], |r| {
            let (key, kind, title, path, body): (String, String, String, Option<String>, String) = (r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?);
            Ok(doc_hash(&key, &kind, &title, path.as_deref(), &body))
        })
        .optional()
}

/// Most documents in one embed batch (documents with no chunks count too).
const PENDING_DOCS: usize = 256;

/// The next documents to embed, newest first: changed at `cutoff_ms` or before, not in a Session
/// in `busy`, until about `max_texts` chunks (at least one document, even a larger one). Read in
/// the order of `embed_pending_order`, filtered in SQL, at most `PENDING_DOCS` rows.
pub fn pending_batch(conn: &Connection, cutoff_ms: i64, busy: &HashSet<String>, max_texts: usize) -> rusqlite::Result<Vec<Pending>> {
    let mut rows = conn.prepare_cached(
        "SELECT p.doc_id, p.version FROM embed_pending p JOIN docs d ON d.id = p.doc_id \
         WHERE p.changed_ms <= ?1 AND (d.session_id IS NULL OR d.session_id NOT IN (SELECT value FROM json_each(?2))) \
         ORDER BY p.ts_ms DESC, p.doc_id DESC LIMIT ?3",
    )?;
    let mut doc = conn.prepare_cached(DOC_FOR_HASH)?;
    let (mut out, mut texts) = (Vec::new(), 0usize);
    let mut it = rows.query(params![cutoff_ms, busy_json(busy), PENDING_DOCS as i64])?;
    while let Some(r) = it.next()? {
        let (doc_id, version): (i64, i64) = (r.get(0)?, r.get(1)?);
        let (key, kind, title, path, body): (String, String, String, Option<String>, String) =
            doc.query_row([doc_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?;
        let hash = doc_hash(&key, &kind, &title, path.as_deref(), &body);
        let chunks = Kind::parse(&kind).map(|k| chunk::chunks(k, &title, path.as_deref(), &body)).unwrap_or_default();
        if texts > 0 && texts + chunks.len() > max_texts {
            break;
        }
        texts += chunks.len();
        out.push(Pending { doc_id, version, hash, chunks });
        if texts >= max_texts {
            break;
        }
    }
    Ok(out)
}

/// Session ids as a JSON array, for `json_each`.
fn busy_json(busy: &HashSet<String>) -> String {
    serde_json::to_string(busy).unwrap_or_else(|_| "[]".into())
}

/// The earliest `changed_ms` after `cutoff_ms` (a change still settling), if any.
pub fn next_settled(conn: &Connection, cutoff_ms: i64) -> rusqlite::Result<Option<i64>> {
    conn.prepare_cached("SELECT min(changed_ms) FROM embed_pending WHERE changed_ms > ?1")?.query_row([cutoff_ms], |r| r.get(0))
}

/// Replaces a document's chunks with `chunks` and their `vectors`, if it is still pending at
/// `version` and still the document read (`hash`): not changed or removed since, and its id not
/// taken by another document (ids and versions start again after a delete). Returns whether it
/// stored them.
#[allow(clippy::too_many_arguments, reason = "one document's vectors and what they were read from")]
pub fn store_chunks(tx: &Transaction, doc_id: i64, version: i64, hash: u64, model: &str, chunks: &[Chunk], vectors: &[Vec<f32>]) -> rusqlite::Result<bool> {
    let now: Option<i64> = tx.prepare_cached("SELECT version FROM embed_pending WHERE doc_id = ?1")?.query_row([doc_id], |r| r.get(0)).optional()?;
    if now != Some(version) || stored_doc_hash(tx, doc_id)? != Some(hash) {
        return Ok(false);
    }
    tx.prepare_cached("DELETE FROM chunks WHERE doc_id = ?1")?.execute([doc_id])?;
    let mut insert = tx.prepare_cached("INSERT INTO chunks(doc_id, ord, start, \"end\", model, vec) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")?;
    for (ord, (c, v)) in chunks.iter().zip(vectors).enumerate() {
        insert.execute(params![doc_id, ord as i64, c.start as i64, c.end as i64, model, super::embed::encode(v)])?;
    }
    tx.prepare_cached("DELETE FROM embed_pending WHERE doc_id = ?1")?.execute([doc_id])?;
    Ok(true)
}

/// `(done, total)` of the work the embed worker can do now: embeddable documents with their
/// vectors stored, out of those plus the pending ones it may embed. Pending documents still
/// settling (changed after `cutoff_ms`) or in a `busy` Session are left out of both, so a running
/// Turn does not keep the state at `Embedding`; they count once they can be embedded.
pub fn embed_counts(conn: &Connection, cutoff_ms: i64, busy: &HashSet<String>) -> rusqlite::Result<(u32, u32)> {
    let all: i64 = conn.prepare_cached(&format!("SELECT count(*) FROM docs WHERE kind IN ({})", chunk::embeddable_sql()))?.query_row([], |r| r.get(0))?;
    let pending: i64 = conn.prepare_cached("SELECT count(*) FROM embed_pending")?.query_row([], |r| r.get(0))?;
    let ready: i64 = conn
        .prepare_cached(
            "SELECT count(*) FROM embed_pending p JOIN docs d ON d.id = p.doc_id \
             WHERE p.changed_ms <= ?1 AND (d.session_id IS NULL OR d.session_id NOT IN (SELECT value FROM json_each(?2)))",
        )?
        .query_row(params![cutoff_ms, busy_json(busy)], |r| r.get(0))?;
    let n = |v: i64| u32::try_from(v.max(0)).unwrap_or(u32::MAX);
    let done = n(all - pending);
    Ok((done, done.saturating_add(n(ready))))
}

/// Makes `model` the model of the stored vectors: when another one (or none) was, every vector
/// is removed and every embeddable document queued (at once, no settle time). Returns whether it
/// changed.
pub fn set_embed_model(conn: &mut Connection, model: &str) -> rusqlite::Result<bool> {
    let stored: Option<String> = conn.query_row("SELECT value FROM meta WHERE key = 'embed_model'", [], |r| r.get(0)).optional()?;
    if stored.as_deref() == Some(model) {
        return Ok(false);
    }
    let tx = conn.transaction()?;
    tx.execute("DELETE FROM chunks", [])?;
    tx.execute(
        &format!(
            "INSERT INTO embed_pending(doc_id, version, changed_ms, ts_ms) SELECT id, 1, 0, ts_ms FROM docs WHERE kind IN ({}) \
             ON CONFLICT(doc_id) DO UPDATE SET version = version + 1, changed_ms = 0",
            chunk::embeddable_sql()
        ),
        [],
    )?;
    tx.execute("INSERT INTO meta(key, value) VALUES ('embed_model', ?1) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [model])?;
    commit(tx)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_files_use_the_larger_page_size() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open(dir.path()).unwrap();
        let n: i64 = conn.query_row("PRAGMA page_size", [], |r| r.get(0)).unwrap();
        assert_eq!(n, PAGE_SIZE);
    }

    #[test]
    fn a_schema_of_another_version_is_rebuilt() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open(dir.path()).unwrap();
        conn.execute("INSERT INTO docs(key, kind, title) VALUES ('s:x', 'session', 'old')", []).unwrap();
        conn.execute("UPDATE meta SET value = '0' WHERE key = 'schema_version'", []).unwrap();
        drop(conn);
        let conn = open(dir.path()).unwrap();
        let n: i64 = conn.query_row("SELECT count(*) FROM docs", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0);
        let v: String = conn.query_row("SELECT value FROM meta WHERE key = 'schema_version'", [], |r| r.get(0)).unwrap();
        assert_eq!(v, SCHEMA_VERSION);
    }

    #[test]
    fn a_corrupt_file_is_moved_aside_and_one_copy_kept() {
        let dir = tempfile::tempdir().unwrap();
        for _ in 0..2 {
            std::fs::write(path(dir.path()), b"this is not a database, just made-up bytes of text").unwrap();
            let conn = open(dir.path()).unwrap();
            let n: i64 = conn.query_row("SELECT count(*) FROM docs", [], |r| r.get(0)).unwrap();
            assert_eq!(n, 0);
            drop(conn);
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        let broken: Vec<_> = std::fs::read_dir(dir.path()).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().contains(".broken-")).collect();
        assert_eq!(broken.len(), 1);
    }

    #[test]
    fn fts_follows_inserts_updates_and_deletes() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open(dir.path()).unwrap();
        let tx = conn.transaction().unwrap();
        let doc = Doc {
            key: "m:s:1",
            kind: Kind::AgentMessage,
            session_id: Some("s"),
            thread_id: Some("t"),
            seq: Some(1),
            path: None,
            ts_ms: 0,
            folder: None,
            archived: false,
            title: "",
            body: "binds to ",
        };
        upsert(&tx, &doc).unwrap();
        append_body(&tx, "m:s:1", "port 8787").unwrap();
        commit(tx).unwrap();
        let count = |conn: &Connection, q: &str| -> i64 { conn.query_row("SELECT count(*) FROM docs_fts WHERE docs_fts MATCH ?1", [q], |r| r.get(0)).unwrap() };
        assert_eq!(count(&conn, "\"port\""), 1);
        assert_eq!(count(&conn, "\"binds\""), 1);
        // A row already in docs_fts, changed in a later transaction.
        let tx = conn.transaction().unwrap();
        append_body(&tx, "m:s:1", " and host").unwrap();
        commit(tx).unwrap();
        assert_eq!(count(&conn, "\"port\" \"host\""), 1);
        // Made and removed in one transaction: never reaches docs_fts.
        let tx = conn.transaction().unwrap();
        upsert(&tx, &Doc { key: "m:s:2", seq: Some(2), body: "gone", ..doc }).unwrap();
        delete_doc(&tx, "m:s:2").unwrap();
        delete_doc(&tx, "m:s:1").unwrap();
        commit(tx).unwrap();
        assert_eq!(count(&conn, "\"port\""), 0);
        assert_eq!(count(&conn, "\"gone\""), 0);
        let check: rusqlite::Result<()> = conn.execute_batch("INSERT INTO docs_fts(docs_fts, rank) VALUES ('integrity-check', 1)");
        assert!(check.is_ok(), "{check:?}");
        let pending: i64 = conn.query_row("SELECT count(*) FROM fts_pending", [], |r| r.get(0)).unwrap();
        assert_eq!(pending, 0);
    }

    fn doc<'a>(key: &'a str, kind: Kind, body: &'a str) -> Doc<'a> {
        Doc { key, kind, session_id: Some("s"), thread_id: None, seq: None, path: None, ts_ms: 0, folder: None, archived: false, title: "", body }
    }

    fn pending(conn: &Connection) -> Vec<(String, i64)> {
        let mut stmt = conn.prepare("SELECT d.key, p.version FROM embed_pending p JOIN docs d ON d.id = p.doc_id ORDER BY d.key").unwrap();
        stmt.query_map([], |r| Ok((r.get(0).unwrap(), r.get(1).unwrap()))).unwrap().map(Result::unwrap).collect()
    }

    fn write(conn: &mut Connection, f: impl FnOnce(&Transaction)) {
        let tx = conn.transaction().unwrap();
        f(&tx);
        commit(tx).unwrap();
    }

    #[test]
    fn changes_to_embeddable_documents_queue_them_with_a_new_version() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open(dir.path()).unwrap();
        write(&mut conn, |tx| {
            upsert(tx, &doc("s:s", Kind::Session, "folder branch")).unwrap();
            upsert(tx, &doc("m:s:1", Kind::AgentMessage, "binds to ")).unwrap();
            upsert(tx, &doc("t:x", Kind::Task, "a made-up task body")).unwrap();
        });
        assert_eq!(pending(&conn), [("m:s:1".to_owned(), 1), ("t:x".to_owned(), 1)], "not the Session row");
        write(&mut conn, |tx| append_body(tx, "m:s:1", "port 8787").unwrap());
        // The same text again, and a change of other columns: no new version.
        write(&mut conn, |tx| upsert(tx, &doc("t:x", Kind::Task, "a made-up task body")).unwrap());
        conn.execute("UPDATE docs SET archived = 1", []).unwrap();
        assert_eq!(pending(&conn), [("m:s:1".to_owned(), 2), ("t:x".to_owned(), 1)]);
        // Stored only at the version read.
        let id: i64 = conn.query_row("SELECT id FROM docs WHERE key = 'm:s:1'", [], |r| r.get(0)).unwrap();
        let c = chunk::chunks(Kind::AgentMessage, "", None, "binds to port 8787 on loopback");
        let tx = conn.transaction().unwrap();
        let hash = stored_doc_hash(&tx, id).unwrap().unwrap();
        assert!(!store_chunks(&tx, id, 1, hash, "m", &c, &[vec![1.0]]).unwrap());
        assert!(store_chunks(&tx, id, 2, hash, "m", &c, &[vec![1.0]]).unwrap());
        commit(tx).unwrap();
        assert_eq!(pending(&conn), [("t:x".to_owned(), 1)]);
        let all_settled = crate::log::now_ms() + 1000;
        assert_eq!(embed_counts(&conn, all_settled, &HashSet::new()).unwrap(), (1, 2));
        // Still settling, or in a busy Session: not counted as work to do.
        assert_eq!(embed_counts(&conn, 0, &HashSet::new()).unwrap(), (1, 1));
        assert_eq!(embed_counts(&conn, all_settled, &HashSet::from(["s".to_owned()])).unwrap(), (1, 1));
        // A delete removes chunks and the pending row.
        write(&mut conn, |tx| {
            delete_doc(tx, "m:s:1").unwrap();
            delete_doc(tx, "t:x").unwrap();
        });
        let n: i64 = conn.query_row("SELECT count(*) FROM chunks", [], |r| r.get(0)).unwrap();
        assert_eq!((n, pending(&conn).len()), (0, 0));
    }

    #[test]
    fn another_model_drops_the_vectors_and_queues_everything() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open(dir.path()).unwrap();
        write(&mut conn, |tx| upsert(tx, &doc("m:s:1", Kind::UserMessage, "a made-up question about ports")).unwrap());
        assert!(set_embed_model(&mut conn, "a").unwrap());
        let id: i64 = conn.query_row("SELECT id FROM docs", [], |r| r.get(0)).unwrap();
        let c = chunk::chunks(Kind::UserMessage, "", None, "a made-up question about ports");
        let tx = conn.transaction().unwrap();
        let version = pending(&tx)[0].1;
        let hash = stored_doc_hash(&tx, id).unwrap().unwrap();
        assert!(store_chunks(&tx, id, version, hash, "a", &c, &[vec![0.5, 0.5]]).unwrap());
        commit(tx).unwrap();
        assert!(!set_embed_model(&mut conn, "a").unwrap());
        assert_eq!(pending(&conn).len(), 0);
        assert!(set_embed_model(&mut conn, "b").unwrap());
        let n: i64 = conn.query_row("SELECT count(*) FROM chunks", [], |r| r.get(0)).unwrap();
        assert_eq!((n, pending(&conn).len()), (0, 1));
        let changed: i64 = conn.query_row("SELECT changed_ms FROM embed_pending", [], |r| r.get(0)).unwrap();
        assert_eq!(changed, 0, "no settle time");
    }

    #[test]
    fn pending_batches_take_the_newest_settled_documents_of_idle_sessions() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open(dir.path()).unwrap();
        let long = "word ".repeat(1000);
        write(&mut conn, |tx| {
            upsert(tx, &Doc { ts_ms: 1, ..doc("m:s:1", Kind::UserMessage, "an older made-up question") }).unwrap();
            upsert(tx, &Doc { ts_ms: 2, ..doc("m:s:2", Kind::AgentMessage, &long) }).unwrap();
            upsert(tx, &Doc { ts_ms: 3, session_id: Some("busy"), ..doc("m:b:1", Kind::UserMessage, "a question in a busy session") }).unwrap();
            upsert(tx, &Doc { ts_ms: 4, ..doc("m:s:3", Kind::UserMessage, "ok") }).unwrap();
        });
        let busy = HashSet::from(["busy".to_owned()]);
        let keys = |b: &[Pending]| -> Vec<i64> { b.iter().map(|p| p.doc_id).collect() };
        // Not settled yet.
        assert!(pending_batch(&conn, 0, &busy, 16).unwrap().is_empty());
        let later = crate::log::now_ms() + 1000;
        assert!(next_settled(&conn, 0).unwrap().is_some());
        let b = pending_batch(&conn, later, &busy, 16).unwrap();
        // Newest first: the short one (no chunks), then the long one (4 chunks) and the older one.
        assert_eq!(b.iter().map(|p| p.chunks.len()).collect::<Vec<_>>(), [0, 4, 1]);
        // A small budget still takes one document.
        let b2 = pending_batch(&conn, later, &busy, 2).unwrap();
        assert_eq!(keys(&b2), keys(&b[..2]));
        // A newer ts_ms moves a document to the front.
        conn.execute("UPDATE docs SET ts_ms = 9 WHERE key = 'm:s:1'", []).unwrap();
        let b3 = pending_batch(&conn, later, &busy, 16).unwrap();
        assert_eq!(keys(&b3), [b[2].doc_id, b[0].doc_id, b[1].doc_id]);
    }

    #[test]
    fn vectors_are_not_stored_under_another_document_that_took_the_id() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open(dir.path()).unwrap();
        write(&mut conn, |tx| {
            upsert(tx, &Doc { ts_ms: 1, ..doc("m:a:1", Kind::AgentMessage, "an older made-up message about apples") }).unwrap();
            upsert(tx, &Doc { ts_ms: 2, ..doc("m:a:2", Kind::AgentMessage, "a made-up message about the dev server port") }).unwrap();
        });
        let later = crate::log::now_ms() + 1000;
        let read = pending_batch(&conn, later, &HashSet::new(), 1).unwrap().remove(0);
        // While it is embedded: it is removed and another Session's message is indexed.
        write(&mut conn, |tx| {
            delete_doc(tx, "m:a:2").unwrap();
            upsert(tx, &Doc { session_id: Some("b"), ..doc("m:b:1", Kind::AgentMessage, "a made-up recipe for bread") }).unwrap();
        });
        let id: i64 = conn.query_row("SELECT id FROM docs WHERE key = 'm:b:1'", [], |r| r.get(0)).unwrap();
        let version: i64 = conn.query_row("SELECT version FROM embed_pending WHERE doc_id = ?1", [id], |r| r.get(0)).unwrap();
        assert_eq!((id, version), (read.doc_id, read.version), "the id and version came back");
        let tx = conn.transaction().unwrap();
        assert!(!store_chunks(&tx, read.doc_id, read.version, read.hash, "m", &read.chunks, &[vec![1.0]]).unwrap());
        commit(tx).unwrap();
        let n: i64 = conn.query_row("SELECT count(*) FROM chunks", [], |r| r.get(0)).unwrap();
        assert_eq!((n, pending(&conn).len()), (0, 2));
    }

    #[test]
    fn the_pending_order_comes_from_an_index_not_a_sort() {
        let dir = tempfile::tempdir().unwrap();
        let conn = open(dir.path()).unwrap();
        let plan: Vec<String> = conn
            .prepare(
                "EXPLAIN QUERY PLAN SELECT p.doc_id, p.version FROM embed_pending p JOIN docs d ON d.id = p.doc_id \
                 WHERE p.changed_ms <= ?1 AND (d.session_id IS NULL OR d.session_id NOT IN (SELECT value FROM json_each(?2))) \
                 ORDER BY p.ts_ms DESC, p.doc_id DESC LIMIT ?3",
            )
            .unwrap()
            .query_map(params![0, "[]", 10], |r| r.get(3))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        assert!(plan.iter().any(|l| l.contains("embed_pending_order")), "{plan:?}");
        assert!(!plan.iter().any(|l| l.contains("TEMP B-TREE")), "{plan:?}");
    }
}
