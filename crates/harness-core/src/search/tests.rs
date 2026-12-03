//! The indexer on made-up logs, with fake sources (no Harness).

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;

use super::*;
use crate::api::{EVENT_SCHEMA_VERSION, Event, EventKind, SearchKind};

#[derive(Default)]
struct Fake {
    sessions: Mutex<Vec<SessionSource>>,
    /// On the next `sessions()` read: delete this Session from the index after the list was
    /// taken (the read is stale, as when a delete runs right after it).
    forget_after_read: Mutex<Option<(std::sync::Weak<SearchIndex>, String)>>,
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
    ix.query(q, &[], &Default::default(), None).unwrap().0.into_iter().map(|h| (h.kind, h.seq)).collect()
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
    let turn = |t: &str| EventKind::TurnStarted { turn_id: "t".into(), text: t.into(), attachments: vec![], context: None, origin: None };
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
    let r = ix.query("5173", &[], &Default::default(), None).unwrap().0;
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
    let r = ix.query("durian", &[], &Default::default(), None).unwrap().0;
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
