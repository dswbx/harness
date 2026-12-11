//! Search Index timing (ADR 0037, plan section 8): 50 000 made-up message documents (about 75 MB
//! of text) in 500 Session Logs. Reports indexing speed, index size and query p50/p95/p99.
//! Run: `cargo test --release -p harness-core --test search_perf -- --ignored --nocapture`.
#![allow(clippy::unwrap_used, reason = "tests fail loudly")]

use std::io::Write;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use harness_core::api::{EVENT_SCHEMA_VERSION, Event, EventKind, SearchFilters};
use harness_core::search::{FileDoc, FileSource, SearchIndex, SessionSource, Sources};

const SESSIONS: usize = 500;
const MESSAGES: usize = 100;
/// Words per message: about 1.2 KB of text each.
const WORDS: usize = 170;

struct Fake(Vec<SessionSource>);

impl Sources for Fake {
    fn sessions(&self) -> Option<Vec<SessionSource>> {
        Some(self.0.clone())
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

/// xorshift: the same made-up text every run.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    /// Skewed toward small numbers, like word frequencies.
    fn zipf(&mut self, n: usize) -> usize {
        let u = (self.next() % 1_000_000) as f64 / 1_000_000.0;
        ((n as f64).powf(u) - 1.0) as usize % n
    }
}

/// A vocabulary of made-up words from syllables.
fn vocabulary(rng: &mut Rng, n: usize) -> Vec<String> {
    const SYL: [&str; 24] = [
        "ka", "lo", "mi", "ren", "tu", "sa", "por", "vel", "dan", "qui", "zo", "ber", "nix", "ta", "ul", "fen", "gra", "hop", "jin", "wex", "yo", "cra", "dra",
        "ple",
    ];
    (0..n)
        .map(|_| {
            let k = 2 + (rng.next() % 3) as usize;
            (0..k).map(|_| SYL[(rng.next() % SYL.len() as u64) as usize]).collect::<String>()
        })
        .collect()
}

/// The Sessions, the log bytes and the message text bytes.
fn write_logs(root: &Path, vocab: &[String], rng: &mut Rng) -> (Vec<SessionSource>, u64, u64) {
    let mut sessions = Vec::new();
    let (mut bytes, mut text_bytes) = (0u64, 0u64);
    for s in 0..SESSIONS {
        let id = format!("perf-{s:04}");
        let dir = root.join("sessions").join(&id);
        std::fs::create_dir_all(dir.join("panels")).unwrap();
        let mut out = std::io::BufWriter::new(std::fs::File::create(dir.join("log.jsonl")).unwrap());
        let mut seq = 0u64;
        for m in 0..MESSAGES {
            let text: Vec<&str> = (0..WORDS).map(|_| vocab[rng.zipf(vocab.len())].as_str()).collect();
            let text = text.join(" ");
            text_bytes += text.len() as u64;
            let kind = if m % 2 == 0 {
                EventKind::TurnStarted {
                    turn_id: format!("t{m}"),
                    text,
                    attachments: vec![],
                    context: None,
                    origin: None,
                    voice: vec![],
                    voice_timelines: vec![],
                }
            } else {
                EventKind::AgentMessageChunk { text, parent_tool_call_id: None }
            };
            let e = Event { v: EVENT_SCHEMA_VERSION, seq, session_id: id.clone(), thread_id: Some("main".into()), ts_ms: 1_700_000_000_000 + seq as i64, kind };
            let line = serde_json::to_string(&e).unwrap();
            bytes += line.len() as u64 + 1;
            writeln!(out, "{line}").unwrap();
            seq += 1;
            if m % 2 == 1 {
                let end = Event { kind: EventKind::TurnEnded { turn_id: format!("t{}", m - 1), stop_reason: "end_turn".into() }, seq, ..e };
                writeln!(out, "{}", serde_json::to_string(&end).unwrap()).unwrap();
                seq += 1;
            }
        }
        out.flush().unwrap();
        sessions.push(SessionSource {
            id: id.clone(),
            dir,
            title: format!("Made-up session {s}"),
            folder: format!("/work/project-{}", s % 7),
            branch: Some("main".into()),
            agent: "Fake".into(),
            archived: false,
            updated_ms: s as i64,
        });
    }
    (sessions, bytes, text_bytes)
}

fn dir_size(dir: &Path) -> u64 {
    let mut total = 0;
    for e in std::fs::read_dir(dir).unwrap().flatten() {
        let n = e.metadata().map(|m| m.len()).unwrap_or(0);
        println!("  {}: {:.1} MB", e.file_name().to_string_lossy(), n as f64 / 1e6);
        total += n;
    }
    total
}

#[test]
#[ignore = "timing bench: run with --release -- --ignored"]
fn search_perf() {
    let tmp = tempfile::tempdir().unwrap();
    let mut rng = Rng(0x5eed_1234_abcd_0001);
    let vocab = vocabulary(&mut rng, 20_000);
    let (sessions, log_bytes, text_bytes) = write_logs(tmp.path(), &vocab, &mut rng);

    let ix = SearchIndex::open(tmp.path());
    let started = Instant::now();
    ix.start(Arc::new(Fake(sessions)));
    assert!(ix.flush(Duration::from_secs(600)));
    let took = started.elapsed();
    let index_bytes = dir_size(&tmp.path().join("search"));
    let docs = SESSIONS * MESSAGES;
    println!(
        "indexed {docs} docs, {:.1} MB of log in {:.2}s: {:.1} MB/s; index {:.1} MB",
        log_bytes as f64 / 1e6,
        took.as_secs_f64(),
        log_bytes as f64 / 1e6 / took.as_secs_f64(),
        index_bytes as f64 / 1e6
    );
    println!("index / text ({:.1} MB): {:.2}x", text_bytes as f64 / 1e6, index_bytes as f64 / text_bytes as f64);

    // Common, mid and rare words, prefixes, two words, phrases.
    let mut queries: Vec<String> = Vec::new();
    for i in 0..300 {
        let w = |r: &mut Rng| vocab[r.zipf(vocab.len())].clone();
        let q = match i % 6 {
            0 => w(&mut rng),
            1 => vocab[(rng.next() % vocab.len() as u64) as usize].clone(),
            2 => w(&mut rng).chars().take(3).collect(),
            3 => format!("{} {}", w(&mut rng), w(&mut rng)),
            4 => format!("\"{} {}\"", w(&mut rng), w(&mut rng)),
            _ => format!("{} {}", w(&mut rng), vocab[(rng.next() % vocab.len() as u64) as usize].chars().take(4).collect::<String>()),
        };
        queries.push(q);
    }
    let filters = SearchFilters { current_folder: Some("/work/project-3".into()), ..Default::default() };
    for q in queries.iter().take(20) {
        ix.query(q, &[], &filters, None, false).unwrap();
    }
    let mut timed: Vec<(Duration, &String, u32)> = queries
        .iter()
        .map(|q| {
            let t = Instant::now();
            let (_, counts) = ix.query(q, &[], &filters, None, false).unwrap();
            (t.elapsed(), q, counts.iter().map(|c| c.count).sum())
        })
        .collect();
    timed.sort();
    for (t, q, n) in timed.iter().rev().take(5) {
        println!("slow: {t:?} {q:?} ({n} matches)");
    }
    let times: Vec<Duration> = timed.iter().map(|t| t.0).collect();
    let p = |q: f64| times[((times.len() as f64 * q) as usize).min(times.len() - 1)];
    println!("query over {} queries: p50 {:?}  p95 {:?}  p99 {:?}  max {:?}", times.len(), p(0.50), p(0.95), p(0.99), times[times.len() - 1]);
    ix.shutdown(Duration::from_secs(5));
    // `SEARCH_PERF_KEEP=<dir>`: keep the index there to look at it.
    if let Some(keep) = std::env::var_os("SEARCH_PERF_KEEP") {
        std::fs::create_dir_all(&keep).unwrap();
        std::fs::copy(tmp.path().join("search/index.sqlite"), Path::new(&keep).join("index.sqlite")).unwrap();
    }
}
