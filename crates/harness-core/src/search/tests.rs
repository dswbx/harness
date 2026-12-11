//! The indexer on made-up logs, with fake sources (no Harness).

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;

use super::*;
use std::sync::atomic::Ordering;

use crate::api::{EVENT_SCHEMA_VERSION, Event, EventKind, SearchKind, SearchMatch, SemanticState};

#[derive(Default)]
struct Fake {
    sessions: Mutex<Vec<SessionSource>>,
    /// On the next `sessions()` read: delete this Session from the index after the list was
    /// taken (the read is stale, as when a delete runs right after it).
    forget_after_read: Mutex<Option<(std::sync::Weak<SearchIndex>, String)>>,
    /// Sessions that run a Turn.
    busy: Mutex<std::collections::HashSet<String>>,
}

impl Sources for Fake {
    fn sessions(&self) -> Option<Vec<SessionSource>> {
        let list = self.sessions.lock().clone();
        if let Some((ix, id)) = self.forget_after_read.lock().take() {
            self.sessions.lock().retain(|s| s.id != id);
            if let Some(ix) = ix.upgrade() {
                ix.forget(&id);
            }
        }
        Some(list)
    }
    fn shared(&self) -> Option<Vec<FileSource>> {
        Some(Vec::new())
    }
    fn shared_doc(&self, _: &str) -> Option<FileDoc> {
        None
    }
    fn tasks(&self) -> Option<Vec<FileSource>> {
        Some(Vec::new())
    }
    fn task_doc(&self, _: &str) -> Option<FileDoc> {
        None
    }
    fn busy(&self, session_id: &str) -> bool {
        self.busy.lock().contains(session_id)
    }
}

fn session(dir: &Path, id: &str) -> SessionSource {
    let sdir = dir.join("sessions").join(id);
    std::fs::create_dir_all(sdir.join("panels")).unwrap();
    SessionSource {
        id: id.into(),
        dir: sdir,
        title: "Made-up session".into(),
        folder: "/tmp/made-up".into(),
        branch: None,
        agent: "Fake".into(),
        archived: false,
        updated_ms: 1,
    }
}

fn line(seq: u64, kind: EventKind) -> String {
    let e = Event { v: EVENT_SCHEMA_VERSION, seq, session_id: "s".into(), thread_id: Some("main".into()), ts_ms: crate::log::now_ms(), kind };
    format!("{}\n", serde_json::to_string(&e).unwrap())
}

fn chunk(text: &str) -> EventKind {
    EventKind::AgentMessageChunk { text: text.into(), parent_tool_call_id: None }
}

fn append(path: &Path, text: &str) {
    std::fs::OpenOptions::new().create(true).append(true).open(path).unwrap().write_all(text.as_bytes()).unwrap();
}

fn log_path(s: &SessionSource) -> PathBuf {
    s.dir.join("log.jsonl")
}

fn hits(ix: &SearchIndex, q: &str) -> Vec<(SearchKind, Option<u64>)> {
    ix.query(q, &[], &Default::default(), None, false).unwrap().0.into_iter().map(|h| (h.kind, h.seq)).collect()
}

fn wait_for(ix: &SearchIndex, q: &str) -> Vec<(SearchKind, Option<u64>)> {
    let start = Instant::now();
    loop {
        let h = hits(ix, q);
        if !h.is_empty() || start.elapsed() > Duration::from_secs(10) {
            return h;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_message_split_across_batches_stays_one_document() {
    let dir = tempfile::tempdir().unwrap();
    let s = session(dir.path(), "s");
    let mut text = line(0, chunk("alphaword "));
    for seq in 1..(indexer_batch_lines() as u64 + 500) {
        text.push_str(&line(seq, chunk("filler ")));
    }
    text.push_str(&line(indexer_batch_lines() as u64 + 500, chunk("zebraword")));
    append(&log_path(&s), &text);
    let fake = Arc::new(Fake::default());
    fake.sessions.lock().push(s);
    let ix = SearchIndex::open(dir.path());
    ix.start(fake);
    assert!(ix.flush(Duration::from_secs(30)));
    assert_eq!(hits(&ix, "alphaword"), [(SearchKind::AgentMessage, Some(0))]);
    assert_eq!(hits(&ix, "zebraword"), [(SearchKind::AgentMessage, Some(0))]);
    assert_eq!(ix.state(), IndexState::Ready);
    ix.shutdown(Duration::from_secs(5));
    assert!(!ix.is_running());
}

fn indexer_batch_lines() -> usize {
    2000
}

#[test]
fn a_log_shorter_than_the_offset_is_read_again_from_zero() {
    let dir = tempfile::tempdir().unwrap();
    let s = session(dir.path(), "s");
    let turn = |t: &str| EventKind::TurnStarted {
        turn_id: "t".into(),
        text: t.into(),
        attachments: vec![],
        context: None,
        origin: None,
        voice: vec![],
        voice_timelines: vec![],
    };
    append(&log_path(&s), &format!("{}{}", line(0, turn("apple orchard notes")), line(1, chunk("about the apple orchard and more"))));
    let fake = Arc::new(Fake::default());
    fake.sessions.lock().push(s.clone());
    let ix = SearchIndex::open(dir.path());
    ix.start(fake);
    assert!(ix.flush(Duration::from_secs(10)));
    assert_eq!(hits(&ix, "apple").len(), 2, "collapsed per kind: one user and one agent message");
    // Restored from an older copy: shorter than what was read.
    std::fs::write(log_path(&s), line(0, turn("kiwi"))).unwrap();
    assert!(ix.flush(Duration::from_secs(10)));
    assert!(hits(&ix, "apple").is_empty());
    assert_eq!(hits(&ix, "kiwi"), [(SearchKind::UserMessage, Some(0))]);
}

#[test]
fn dropped_signals_lose_nothing_once_the_next_one_comes() {
    let dir = tempfile::tempdir().unwrap();
    let s = session(dir.path(), "s");
    let fake = Arc::new(Fake::default());
    fake.sessions.lock().push(s.clone());
    // A queue of one, nobody reading it yet: every signal after the first is dropped, none waits.
    let ix = SearchIndex::with_queue(dir.path(), 1);
    let notifier = ix.notifier();
    append(&log_path(&s), &line(0, chunk("mango")));
    let started = Instant::now();
    for _ in 0..100 {
        notifier.log("s");
    }
    assert!(started.elapsed() < Duration::from_secs(1), "the writer never waits for the index");
    ix.start(fake);
    assert_eq!(wait_for(&ix, "mango"), [(SearchKind::AgentMessage, Some(0))]);
    // More lines while signals are dropped, then one signal that gets through.
    append(&log_path(&s), &line(1, EventKind::TurnEnded { turn_id: "t".into(), stop_reason: "end_turn".into() }));
    append(&log_path(&s), &line(2, chunk("papaya")));
    notifier.log("s");
    assert_eq!(wait_for(&ix, "papaya"), [(SearchKind::AgentMessage, Some(2))]);
    assert_eq!(hits(&ix, "mango"), [(SearchKind::AgentMessage, Some(0))]);
}

#[test]
fn panel_files_are_indexed_updated_and_removed() {
    let dir = tempfile::tempdir().unwrap();
    let s = session(dir.path(), "s");
    let panels = s.dir.join("panels");
    std::fs::create_dir_all(panels.join("sub")).unwrap();
    std::fs::write(panels.join("ports.md"), "# Port map\nThe dev server uses 5173.").unwrap();
    std::fs::write(panels.join("sub/board.html"), "<h1>Release board</h1><script>var hidden = 'secretword';</script>").unwrap();
    std::fs::write(panels.join("notes.txt"), "plain text is not a panel source").unwrap();
    let fake = Arc::new(Fake::default());
    fake.sessions.lock().push(s.clone());
    let ix = SearchIndex::open(dir.path());
    ix.start(fake);
    assert!(ix.flush(Duration::from_secs(10)));
    let r = ix.query("5173", &[], &Default::default(), None, false).unwrap().0;
    assert_eq!(r.len(), 1);
    assert_eq!((r[0].kind, r[0].path.as_deref()), (SearchKind::Panel, Some("ports.md")));
    assert_eq!(hits(&ix, "release").len(), 1);
    assert!(hits(&ix, "secretword").is_empty());
    assert!(hits(&ix, "plain").is_empty());
    std::fs::remove_file(panels.join("ports.md")).unwrap();
    assert!(ix.flush(Duration::from_secs(10)));
    assert!(hits(&ix, "5173").is_empty());
}

#[test]
fn rebuild_reports_indexing_at_once() {
    let dir = tempfile::tempdir().unwrap();
    let s = session(dir.path(), "s");
    append(&log_path(&s), &line(0, chunk("guava")));
    let fake = Arc::new(Fake::default());
    fake.sessions.lock().push(s);
    let ix = SearchIndex::open(dir.path());
    ix.start(fake);
    assert!(ix.flush(Duration::from_secs(10)));
    assert_eq!(ix.state(), IndexState::Ready);
    ix.rebuild();
    // A Settings poll right after the command must not read Ready before the pass started.
    assert_eq!(ix.state(), IndexState::Indexing { done: 0, total: 0 });
    let start = Instant::now();
    while ix.state() != IndexState::Ready {
        assert!(start.elapsed() < Duration::from_secs(10), "the rebuild never ended");
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(hits(&ix, "guava"), [(SearchKind::AgentMessage, Some(0))]);
}

#[test]
fn a_damaged_file_is_found_by_the_indexer_not_by_open() {
    let dir = tempfile::tempdir().unwrap();
    let s = session(dir.path(), "s");
    append(&log_path(&s), &line(0, chunk("tamarind")));
    let fake = Arc::new(Fake::default());
    fake.sessions.lock().push(s);
    let ix = SearchIndex::open(dir.path());
    ix.start(fake.clone());
    assert!(ix.flush(Duration::from_secs(10)));
    ix.shutdown(Duration::from_secs(5));
    drop(ix);
    // Junk over the `chunks` table's root page: the header and `meta` still read fine, and the
    // pass never reads it (no embedder), so only a check of the whole file finds it.
    let file = index::path(&dir.path().join(DIR));
    let (root, page): (i64, i64) = {
        let conn = rusqlite::Connection::open(&file).unwrap();
        conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)").unwrap();
        let root = conn.query_row("SELECT rootpage FROM sqlite_master WHERE name = 'chunks'", [], |r| r.get(0)).unwrap();
        (root, conn.query_row("PRAGMA page_size", [], |r| r.get(0)).unwrap())
    };
    let mut bytes = std::fs::read(&file).unwrap();
    let (root, page) = (usize::try_from(root).unwrap(), usize::try_from(page).unwrap());
    bytes[(root - 1) * page..root * page].fill(0xa5);
    std::fs::write(&file, bytes).unwrap();
    let broken = || std::fs::read_dir(dir.path().join(DIR)).unwrap().flatten().any(|e| e.file_name().to_string_lossy().contains(".broken-"));

    let ix = SearchIndex::open(dir.path());
    assert!(!broken(), "open checked the whole file");
    ix.start(fake);
    assert!(ix.flush(Duration::from_secs(10)));
    assert!(broken(), "the indexer did not find the damage");
    assert_eq!(hits(&ix, "tamarind"), [(SearchKind::AgentMessage, Some(0))]);
    ix.shutdown(Duration::from_secs(5));
}

#[test]
fn a_session_deleted_during_a_pass_gets_no_rows_back() {
    let dir = tempfile::tempdir().unwrap();
    let s = session(dir.path(), "s");
    append(&log_path(&s), &line(0, chunk("lychee")));
    std::fs::write(s.dir.join("panels/notes.md"), "lychee notes").unwrap();
    let fake = Arc::new(Fake::default());
    fake.sessions.lock().push(s);
    let ix = Arc::new(SearchIndex::open(dir.path()));
    ix.start(fake.clone());
    assert!(ix.flush(Duration::from_secs(10)));
    assert_eq!(hits(&ix, "lychee").len(), 2, "a message and a panel");
    assert_eq!(hits(&ix, "made").len(), 1, "the Session row");
    // The pass reads the Session list, then the Session is deleted before it writes.
    *fake.forget_after_read.lock() = Some((Arc::downgrade(&ix), "s".into()));
    assert!(ix.flush(Duration::from_secs(10)));
    assert!(fake.forget_after_read.lock().is_none(), "the delete ran during the pass");
    assert!(hits(&ix, "lychee").is_empty());
    assert!(hits(&ix, "made").is_empty());
    ix.shutdown(Duration::from_secs(5));
}

#[test]
fn hit_marker_characters_in_text_do_not_shift_highlights() {
    let dir = tempfile::tempdir().unwrap();
    let s = session(dir.path(), "s");
    append(&log_path(&s), &line(0, chunk("a\u{1}b\u{2}c durian here")));
    let fake = Arc::new(Fake::default());
    fake.sessions.lock().push(s);
    let ix = SearchIndex::open(dir.path());
    ix.start(fake);
    assert!(ix.flush(Duration::from_secs(10)));
    let r = ix.query("durian", &[], &Default::default(), None, false).unwrap().0;
    assert_eq!(r.len(), 1);
    assert_eq!(r[0].snippet, "abc durian here");
    let utf16: Vec<u16> = r[0].snippet.encode_utf16().collect();
    let marked: Vec<String> = r[0].snippet_ranges.iter().map(|[a, b]| String::from_utf16(&utf16[*a as usize..*b as usize]).unwrap()).collect();
    assert_eq!(marked, ["durian"]);
}

#[test]
fn queries_do_not_wait_for_the_writer_lock() {
    let dir = tempfile::tempdir().unwrap();
    let s = session(dir.path(), "s");
    append(&log_path(&s), &line(0, chunk("quince")));
    let fake = Arc::new(Fake::default());
    fake.sessions.lock().push(s);
    let ix = Arc::new(SearchIndex::open(dir.path()));
    ix.start(fake);
    assert!(ix.flush(Duration::from_secs(10)));
    // A long indexer batch holds the writer's lock.
    let held = ix.inner.store.lock();
    let (tx, rx) = std::sync::mpsc::channel();
    let q = ix.clone();
    std::thread::spawn(move || {
        let _ = tx.send(hits(&q, "quince"));
    });
    let got = rx.recv_timeout(Duration::from_secs(5));
    drop(held);
    assert_eq!(got.unwrap(), [(SearchKind::AgentMessage, Some(0))]);
}

// Semantic search (v2), with the fake embedder.

fn fake_embedder(model: &str) -> Arc<FakeEmbedder> {
    Arc::new(FakeEmbedder::new(model))
}

fn count(ix: &SearchIndex, sql: &str) -> i64 {
    let store = ix.inner.store.lock();
    store.as_ref().unwrap().query_row(sql, [], |r| r.get(0)).unwrap()
}

fn chunks_of(ix: &SearchIndex, session: &str) -> i64 {
    let store = ix.inner.store.lock();
    store.as_ref().unwrap().query_row("SELECT count(*) FROM chunks c JOIN docs d ON d.id = c.doc_id WHERE d.session_id = ?1", [session], |r| r.get(0)).unwrap()
}

fn until(what: &str, timeout: Duration, f: impl Fn() -> bool) {
    let start = Instant::now();
    while !f() {
        assert!(start.elapsed() < timeout, "timed out waiting for: {what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn wait_ready(ix: &SearchIndex) {
    until("semantic Ready", Duration::from_secs(20), || ix.semantic_progress() == SemanticState::Ready);
}

fn turn(text: &str) -> EventKind {
    EventKind::TurnStarted { turn_id: "t".into(), text: text.into(), attachments: vec![], context: None, origin: None, voice: vec![], voice_timelines: vec![] }
}

/// Sessions with logs (`(id, lines)`), indexed, embed settle time 0.
fn semantic_setup(sessions: &[(&str, &str)]) -> (tempfile::TempDir, Arc<Fake>, Arc<SearchIndex>) {
    let dir = tempfile::tempdir().unwrap();
    let fake = Arc::new(Fake::default());
    for (id, log) in sessions {
        let s = session(dir.path(), id);
        append(&log_path(&s), log);
        fake.sessions.lock().push(s);
    }
    let ix = Arc::new(SearchIndex::open(dir.path()));
    ix.set_embed_settle(Duration::ZERO);
    ix.start(fake.clone());
    assert!(ix.flush(Duration::from_secs(10)));
    (dir, fake, ix)
}

fn semantic_query(ix: &SearchIndex, q: &str, scopes: &[SearchScope], filters: &SearchFilters) -> Vec<SearchHit> {
    ix.query(q, scopes, filters, None, true).unwrap().0
}

#[test]
fn the_worker_embeds_everything_and_done_reaches_total() {
    let log = format!(
        "{}{}{}",
        line(0, turn("where does the dev server bind its port")),
        line(1, chunk("It binds to port 8787 on the loopback address.")),
        line(2, turn("ok"))
    );
    let (dir, _, ix) = semantic_setup(&[("s", &log)]);
    std::fs::write(dir.path().join("sessions/s/panels/notes.md"), "# Notes\n## Ports\nThe dev server uses port 5173 by default.\n").unwrap();
    assert!(ix.flush(Duration::from_secs(10)));
    assert_eq!(ix.semantic_progress(), SemanticState::Off);
    let e = fake_embedder("fake-a");
    ix.set_embedder(Some(e.clone()));
    wait_ready(&ix);
    // Three messages (one too short for chunks) and the panel; the Session row has none.
    assert_eq!(count(&ix, "SELECT count(*) FROM embed_pending"), 0);
    assert_eq!(count(&ix, "SELECT count(DISTINCT doc_id) FROM chunks"), 3);
    assert_eq!(e.texts.load(Ordering::SeqCst), 3);
    let total = count(&ix, &format!("SELECT count(*) FROM docs WHERE kind IN ({})", chunk::embeddable_sql()));
    assert_eq!(total, 4);
    let embedding = ix.inner.semantic.state();
    assert_eq!(embedding, SemanticState::Ready);
    ix.shutdown(Duration::from_secs(5));
    assert!(!ix.is_embedding_running());
}

#[test]
fn a_busy_session_waits_until_it_is_not_busy_and_woken() {
    let a = line(0, turn("apple orchard harvest planning for autumn"));
    let b = line(0, turn("banana plantation harvest planning for spring"));
    let dir = tempfile::tempdir().unwrap();
    let fake = Arc::new(Fake::default());
    for (id, log) in [("a", &a), ("b", &b)] {
        let s = session(dir.path(), id);
        append(&log_path(&s), log);
        fake.sessions.lock().push(s);
    }
    fake.busy.lock().insert("a".into());
    let ix = SearchIndex::open(dir.path());
    ix.set_embed_settle(Duration::ZERO);
    ix.start(fake.clone());
    assert!(ix.flush(Duration::from_secs(10)));
    ix.set_embedder(Some(fake_embedder("fake")));
    until("b embedded", Duration::from_secs(10), || chunks_of(&ix, "b") > 0);
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(chunks_of(&ix, "a"), 0, "a runs a Turn");
    // Only a busy Session's document is left: Ready, not Embedding while the Turn runs.
    until("Ready while a is busy", Duration::from_secs(2), || ix.semantic_progress() == SemanticState::Ready);
    fake.busy.lock().clear();
    ix.wake_embed();
    until("a embedded", Duration::from_secs(2), || chunks_of(&ix, "a") > 0);
    wait_ready(&ix);
}

#[test]
fn a_document_changed_during_its_batch_stays_pending_and_is_embedded_again() {
    let dir = tempfile::tempdir().unwrap();
    let s = session(dir.path(), "s");
    append(&log_path(&s), &line(0, chunk("The first part of a long answer about caching layers. ")));
    let fake = Arc::new(Fake::default());
    fake.sessions.lock().push(s.clone());
    let ix = SearchIndex::open(dir.path());
    ix.set_embed_settle(Duration::ZERO);
    ix.start(fake);
    assert!(ix.flush(Duration::from_secs(10)));
    let e = Arc::new(FakeEmbedder::with_delay("fake", Duration::from_millis(400)));
    ix.set_embedder(Some(e.clone()));
    until("the first batch started", Duration::from_secs(5), || e.calls.load(Ordering::SeqCst) >= 1);
    // The same agent message grows while it is embedded.
    append(&log_path(&s), &line(1, chunk("The second part mentions zeppelins.")));
    assert!(ix.flush(Duration::from_secs(10)));
    wait_ready(&ix);
    assert!(e.calls.load(Ordering::SeqCst) >= 2, "embedded again");
    let end: i64 = count(&ix, "SELECT max(\"end\") FROM chunks");
    let len: i64 = count(&ix, "SELECT length(CAST(body AS BLOB)) FROM docs WHERE kind = 'agent_message'");
    assert_eq!(end, len, "the stored chunk covers the whole new body");
    let hits = semantic_query(&ix, "zeppelins airships", &[], &SearchFilters::default());
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].r#match, SearchMatch::Semantic);
}

#[test]
fn documents_are_embedded_only_after_the_settle_time() {
    let (dir, _, ix) = semantic_setup(&[("s", &line(0, turn("a question about the release checklist")))]);
    let e = fake_embedder("fake");
    ix.set_embedder(Some(e.clone()));
    wait_ready(&ix);
    assert_eq!(e.calls.load(Ordering::SeqCst), 1);
    ix.set_embed_settle(Duration::from_millis(600));
    append(&dir.path().join("sessions/s/log.jsonl"), &line(1, chunk("an answer about the release checklist")));
    let started = Instant::now();
    assert!(ix.flush(Duration::from_secs(10)));
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(e.calls.load(Ordering::SeqCst), 1, "still settling");
    until("embedded", Duration::from_secs(10), || e.calls.load(Ordering::SeqCst) == 2);
    assert!(started.elapsed() >= Duration::from_millis(550), "{:?}", started.elapsed());
    wait_ready(&ix);
}

#[test]
fn another_model_embeds_everything_again() {
    let log = format!("{}{}", line(0, turn("first message about database migrations")), line(1, chunk("second message about schema versions")));
    let (_dir, _, ix) = semantic_setup(&[("s", &log)]);
    let a = fake_embedder("model-a");
    ix.set_embedder(Some(a.clone()));
    wait_ready(&ix);
    assert_eq!(a.texts.load(Ordering::SeqCst), 2);
    // The same model again (a restart): nothing to do.
    let a2 = fake_embedder("model-a");
    ix.set_embedder(Some(a2.clone()));
    wait_ready(&ix);
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(a2.calls.load(Ordering::SeqCst), 0);
    let b = fake_embedder("model-b");
    ix.set_embedder(Some(b.clone()));
    wait_ready(&ix);
    assert_eq!(b.texts.load(Ordering::SeqCst), 2);
    assert_eq!(count(&ix, "SELECT count(*) FROM chunks WHERE model <> 'model-b'"), 0);
    assert_eq!(count(&ix, "SELECT count(*) FROM chunks"), 2);
}

#[test]
fn without_an_embedder_the_worker_idles_and_vectors_stay() {
    let (_dir, _, ix) = semantic_setup(&[("s", &line(0, turn("notes about the deployment pipeline")))]);
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(ix.semantic_progress(), SemanticState::Off);
    assert_eq!(count(&ix, "SELECT count(*) FROM chunks"), 0);
    assert_eq!(count(&ix, "SELECT count(*) FROM embed_pending"), 1);
    let e = fake_embedder("fake");
    ix.set_embedder(Some(e.clone()));
    wait_ready(&ix);
    ix.set_embedder(None);
    assert_eq!(ix.semantic_progress(), SemanticState::Off);
    assert_eq!(count(&ix, "SELECT count(*) FROM chunks"), 1, "vectors stay");
    // Semantic queries are full text only now.
    let hits = semantic_query(&ix, "pipeline", &[], &SearchFilters::default());
    assert_eq!(hits.iter().map(|h| h.r#match).collect::<Vec<_>>(), [SearchMatch::Body]);
    assert!(semantic_query(&ix, "deployment banana", &[], &SearchFilters::default()).is_empty());
    // The host's install state shows while set.
    ix.set_semantic_install(Some(SemanticState::Downloading { done: 1, total: 2 }));
    assert_eq!(ix.semantic_progress(), SemanticState::Downloading { done: 1, total: 2 });
    ix.set_semantic_install(None);
    assert_eq!(ix.semantic_progress(), SemanticState::Off);
}

#[test]
fn a_failing_embedder_reports_failed_and_retries_on_wake() {
    let (_dir, _, ix) = semantic_setup(&[("s", &line(0, turn("notes about the deployment pipeline")))]);
    let e = fake_embedder("fake");
    e.fail.store(true, Ordering::SeqCst);
    ix.set_embedder(Some(e.clone()));
    until("failed", Duration::from_secs(5), || matches!(ix.semantic_progress(), SemanticState::Failed { .. }));
    e.fail.store(false, Ordering::SeqCst);
    ix.wake_embed();
    wait_ready(&ix);
}

#[test]
fn without_an_index_file_semantic_search_says_failed_not_embedding() {
    let dir = tempfile::tempdir().unwrap();
    // A file where the index folder should be: the index cannot be opened.
    std::fs::write(dir.path().join(DIR), "").unwrap();
    let ix = SearchIndex::open(dir.path());
    ix.start(Arc::new(Fake::default()));
    ix.set_embedder(Some(fake_embedder("fake")));
    std::thread::sleep(Duration::from_millis(200));
    assert!(matches!(ix.semantic_progress(), SemanticState::Failed { error } if error.contains("could not be opened")));
    // The host's install state still shows while set.
    ix.set_semantic_install(Some(SemanticState::Loading));
    assert_eq!(ix.semantic_progress(), SemanticState::Loading);
    ix.shutdown(Duration::from_secs(5));
}

#[test]
fn a_file_swap_is_not_reported_as_an_index_that_could_not_be_opened() {
    let dir = tempfile::tempdir().unwrap();
    let ix = SearchIndex::open(dir.path());
    ix.set_embedder(Some(fake_embedder("fake")));
    // As while the indexer moves a broken file aside and opens a new one.
    ix.inner.open.store(false, Ordering::SeqCst);
    assert_eq!(ix.semantic_progress(), SemanticState::Embedding { done: 0, total: 0 });
}

#[test]
fn shutdown_joins_the_worker_during_a_slow_batch() {
    let log: String = (0..40).map(|i| line(i, turn(&format!("message number {i} about a slow embedding model")))).collect();
    let (_dir, _, ix) = semantic_setup(&[("s", &log)]);
    let e = Arc::new(FakeEmbedder::with_delay("slow", Duration::from_millis(700)));
    ix.set_embedder(Some(e.clone()));
    until("a batch started", Duration::from_secs(5), || e.calls.load(Ordering::SeqCst) >= 1);
    let started = Instant::now();
    ix.shutdown(Duration::from_secs(10));
    assert!(started.elapsed() < Duration::from_secs(2), "ends after the call it is in: {:?}", started.elapsed());
    assert!(!ix.is_embedding_running());
    assert!(!ix.is_running());
    assert_eq!(e.calls.load(Ordering::SeqCst), 1, "no batch after stop");
}

#[test]
fn forget_and_rebuild_leave_no_stale_vectors() {
    let log = format!("{}{}", line(0, turn("first message about database migrations")), line(1, chunk("second message about schema versions")));
    let (_dir, _, ix) = semantic_setup(&[("s", &log)]);
    ix.set_embedder(Some(fake_embedder("fake")));
    wait_ready(&ix);
    assert_eq!(count(&ix, "SELECT count(*) FROM chunks"), 2);
    ix.rebuild();
    until("rebuilt", Duration::from_secs(10), || ix.state() == IndexState::Ready);
    wait_ready(&ix);
    assert_eq!(count(&ix, "SELECT count(*) FROM chunks"), 2, "made again from the new rows");
    ix.forget("s");
    assert_eq!(count(&ix, "SELECT count(*) FROM chunks"), 0);
    assert_eq!(count(&ix, "SELECT count(*) FROM embed_pending"), 0);
}

/// Made-up messages: (session, text).
fn messages(list: &[(&str, &[&str])]) -> (tempfile::TempDir, Arc<Fake>, Arc<SearchIndex>) {
    let logs: Vec<(String, String)> =
        list.iter().map(|(id, texts)| (id.to_string(), texts.iter().enumerate().map(|(i, t)| line(i as u64, turn(t))).collect::<String>())).collect();
    let refs: Vec<(&str, &str)> = logs.iter().map(|(a, b)| (a.as_str(), b.as_str())).collect();
    semantic_setup(&refs)
}

#[test]
fn semantic_only_hits_have_the_chunk_as_snippet_and_literal_highlights() {
    let (_dir, _, ix) = messages(&[("s", &["The orchard has apple trees and some pear trees near the river."])]);
    ix.set_embedder(Some(fake_embedder("fake")));
    wait_ready(&ix);
    // "banana" is in no document: full text finds nothing.
    assert!(ix.query("pear orchard banana", &[], &SearchFilters::default(), None, false).unwrap().0.is_empty());
    let (hits, counts) = ix.query("pear orchard banana", &[], &SearchFilters::default(), None, true).unwrap();
    assert!(counts.is_empty(), "counts are full text only");
    assert_eq!(hits.len(), 1);
    let h = &hits[0];
    assert_eq!((h.kind, h.r#match, h.seq), (SearchKind::UserMessage, SearchMatch::Semantic, Some(0)));
    assert_eq!(h.snippet, "The orchard has apple trees and some pear trees near the river.");
    let utf16: Vec<u16> = h.snippet.encode_utf16().collect();
    let marked: Vec<String> = h.snippet_ranges.iter().map(|[a, b]| String::from_utf16(&utf16[*a as usize..*b as usize]).unwrap()).collect();
    assert_eq!(marked, ["orchard", "pear"]);
}

#[test]
fn vector_hits_at_or_under_the_embedders_min_similarity_are_dropped() {
    let (_dir, _, ix) = messages(&[("s", &["The orchard has apple trees and some pear trees near the river."])]);
    let strict = Arc::new(FakeEmbedder { min_similarity: 0.99, ..FakeEmbedder::new("fake") });
    ix.set_embedder(Some(strict));
    wait_ready(&ix);
    // The same query as above scores far below 0.99: no semantic hit.
    assert!(ix.query("pear orchard banana", &[], &SearchFilters::default(), None, true).unwrap().0.is_empty());
    // Full-text hits are not filtered.
    assert_eq!(ix.query("orchard", &[], &SearchFilters::default(), None, true).unwrap().0.len(), 1);
}

#[test]
fn a_document_in_both_lists_ranks_above_one_in_one_list() {
    let (_dir, _, ix) = messages(&[("a", &["apple pie recipe with cinnamon"]), ("b", &["apple zebra stripes in the recipe"])]);
    ix.set_embedder(Some(fake_embedder("fake")));
    wait_ready(&ix);
    let hits = semantic_query(&ix, "apple zebra", &[], &SearchFilters::default());
    let got: Vec<(Option<&str>, SearchMatch)> = hits.iter().map(|h| (h.session_id.as_deref(), h.r#match)).collect();
    assert_eq!(got, [(Some("b"), SearchMatch::Body), (Some("a"), SearchMatch::Semantic)]);
}

#[test]
fn semantic_hits_follow_the_filters_and_collapse() {
    let (dir, fake, ix) = messages(&[("a", &["kiwi smoothie with lime", "kiwi salad with mint"]), ("b", &["kiwi jam with brown sugar"])]);
    std::fs::write(dir.path().join("sessions/a/panels/fruit.md"), "# Fruit\nkiwi notes for the market stall").unwrap();
    // Archive b.
    fake.sessions.lock().iter_mut().filter(|s| s.id == "b").for_each(|s| s.archived = true);
    assert!(ix.flush(Duration::from_secs(10)));
    ix.set_embedder(Some(fake_embedder("fake")));
    wait_ready(&ix);
    let q = "kiwi dessert";
    let hits = semantic_query(&ix, q, &[], &SearchFilters::default());
    let got: Vec<(Option<&str>, SearchKind, u32)> = hits.iter().map(|h| (h.session_id.as_deref(), h.kind, h.more_in_session)).collect();
    assert_eq!(got.len(), 2, "{got:?}");
    assert!(got.contains(&(Some("a"), SearchKind::UserMessage, 1)), "two messages collapsed: {got:?}");
    assert!(got.contains(&(Some("a"), SearchKind::Panel, 0)));
    assert!(hits.iter().all(|h| h.r#match == SearchMatch::Semantic));
    let all = SearchFilters { include_archived: true, ..Default::default() };
    let with_b = semantic_query(&ix, q, &[], &all);
    assert_eq!(with_b.len(), 3, "b is archived: {with_b:#?}");
    let only_b = SearchFilters { session_id: Some("b".into()), include_archived: true, ..Default::default() };
    assert_eq!(semantic_query(&ix, q, &[], &only_b).iter().map(|h| h.session_id.as_deref()).collect::<Vec<_>>(), [Some("b")]);
    let one = SearchFilters { session_id: Some("a".into()), ..Default::default() };
    assert_eq!(semantic_query(&ix, q, &[SearchScope::Messages], &one).len(), 2, "not collapsed in one Session");
    let panels = semantic_query(&ix, q, &[SearchScope::Panels], &SearchFilters::default());
    assert_eq!(panels.iter().map(|h| h.kind).collect::<Vec<_>>(), [SearchKind::Panel]);
    assert!(semantic_query(&ix, q, &[SearchScope::Sessions], &SearchFilters::default()).is_empty());
    let other_folder = SearchFilters { folder: Some("/elsewhere".into()), ..Default::default() };
    assert!(semantic_query(&ix, q, &[], &other_folder).is_empty());
}

#[test]
fn semantic_off_gives_the_full_text_results() {
    let (dir, _, ix) = messages(&[("a", &["port 8787 binds on loopback", "the port map panel", "unrelated words"]), ("b", &["port forwarding rules"])]);
    std::fs::write(dir.path().join("sessions/a/panels/ports.md"), "# Port map\nThe dev server uses port 5173.").unwrap();
    assert!(ix.flush(Duration::from_secs(10)));
    let queries = ["port", "port 8787", "map", "\"port map\"", "nothing here"];
    let filters = [SearchFilters::default(), SearchFilters { session_id: Some("a".into()), ..Default::default() }];
    let run = |semantic: bool| -> Vec<_> {
        queries.iter().flat_map(|q| filters.iter().map(move |f| (q, f))).map(|(q, f)| ix.query(q, &[], f, None, semantic).unwrap()).collect()
    };
    let before = run(false);
    // Asked for, but no embedder: full text.
    assert_eq!(run(true), before);
    ix.set_embedder(Some(fake_embedder("fake")));
    wait_ready(&ix);
    // An embedder, but not asked for.
    assert_eq!(run(false), before);
}
