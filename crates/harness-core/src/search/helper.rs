//! The `harness-embed` helper as an `Embedder` (semantic search, v2): a child process that speaks
//! JSON lines on stdio (protocol in `crates/harness-embed/src/protocol.rs`).
//!
//! - Started with 2 threads (args and the pool env vars) at low CPU priority (`nice -n 10`).
//! - One request at a time: a mutex holds stdin and the reply channel, ids are checked.
//! - A crash (EOF, write error, no reply in time, a line that is not JSON) restarts the helper
//!   once and repeats the request; a second crash in a row fails the embedder for good (the host
//!   makes a new one on retry). An error reply is only that request's error.
//! - Idle: `stop_if_idle` ends the process after `idle` without a request; the next request
//!   starts it again (model load is about 50 ms). `close` and drop kill it.

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Arc;
use std::sync::mpsc::{Receiver, RecvTimeoutError, sync_channel};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::Deserialize;

use super::embed::Embedder;

/// Threads the helper may use (its pools and Accelerate's BLAS).
pub const THREADS: usize = 2;
const THREAD_VARS: &[&str] = &["RAYON_NUM_THREADS", "CANDLE_NUM_THREADS", "VECLIB_MAXIMUM_THREADS"];
/// Runs the helper at low CPU priority without `unsafe` (`setpriority` would need it).
const NICE: &str = "/usr/bin/nice";
/// Stop the helper after this long without a request.
pub const IDLE: Duration = Duration::from_secs(10 * 60);
const READY_TIMEOUT: Duration = Duration::from_secs(30);
/// A batch of 16 chunks takes about a second; this only catches a hung helper.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(120);
/// stderr lines kept for error messages.
const STDERR_TAIL: usize = 20;

#[derive(Debug, Clone)]
pub struct HelperConfig {
    pub exe: PathBuf,
    pub model_dir: PathBuf,
    pub model_id: String,
    /// `Embedder::min_similarity` of the model.
    pub min_similarity: f32,
    pub threads: usize,
    pub idle: Duration,
    pub ready_timeout: Duration,
    pub request_timeout: Duration,
}

impl HelperConfig {
    pub fn new(exe: &Path, model_dir: &Path, model_id: &str) -> Self {
        Self {
            exe: exe.to_owned(),
            model_dir: model_dir.to_owned(),
            model_id: model_id.to_owned(),
            min_similarity: 0.0,
            threads: THREADS,
            idle: IDLE,
            ready_timeout: READY_TIMEOUT,
            request_timeout: REQUEST_TIMEOUT,
        }
    }
}

pub struct HelperEmbedder {
    cfg: HelperConfig,
    dim: usize,
    state: Mutex<State>,
}

struct State {
    proc: Option<Proc>,
    next_id: u64,
    last_used: Instant,
    /// Set after two crashes in a row: every call fails with it.
    failed: Option<String>,
    closed: bool,
    /// Processes started so far (tests).
    spawns: usize,
}

/// Why a request got no vectors.
enum CallError {
    /// The helper answered with an error: only this request failed.
    Reply(String),
    /// The process is gone or broken.
    Crash(String),
}

impl HelperEmbedder {
    /// Starts the helper and waits for its ready line (which gives the dimension).
    pub fn start(cfg: HelperConfig) -> anyhow::Result<Self> {
        let (proc, dim) = Proc::spawn(&cfg)?;
        let state = State { proc: Some(proc), next_id: 1, last_used: Instant::now(), failed: None, closed: false, spawns: 1 };
        Ok(Self { cfg, dim, state: Mutex::new(state) })
    }

    /// Ends the helper process if no request came for `idle`. Does not wait for a request in
    /// flight. Returns whether it stopped one.
    pub fn stop_if_idle(&self) -> bool {
        let Some(mut s) = self.state.try_lock() else { return false };
        if s.proc.is_some() && s.last_used.elapsed() >= self.cfg.idle {
            if let Some(p) = s.proc.take() {
                p.kill();
            }
            tracing::debug!("embed helper stopped after {:?} idle", self.cfg.idle);
            return true;
        }
        false
    }

    /// Kills the helper; later calls fail and start nothing.
    pub fn close(&self) {
        let mut s = self.state.lock();
        s.closed = true;
        if let Some(p) = s.proc.take() {
            p.kill();
        }
    }

    /// Whether the helper failed for good (crashed twice in a row).
    pub fn failed(&self) -> Option<String> {
        self.state.lock().failed.clone()
    }

    /// Whether a helper process runs now, and how many were started (tests, diagnostics).
    pub fn processes(&self) -> (bool, usize) {
        let s = self.state.lock();
        (s.proc.is_some(), s.spawns)
    }

    fn call(&self, kind: &str, texts: &[&str]) -> anyhow::Result<Vec<Vec<f32>>> {
        let mut s = self.state.lock();
        anyhow::ensure!(!s.closed, "the embed helper was stopped");
        if let Some(e) = &s.failed {
            anyhow::bail!("{e}");
        }
        s.last_used = Instant::now();
        let mut last = String::new();
        for attempt in 0..2 {
            if s.proc.is_none() {
                s.spawns += 1;
                match Proc::spawn(&self.cfg) {
                    Ok((p, dim)) if dim == self.dim => s.proc = Some(p),
                    Ok((p, dim)) => {
                        p.kill();
                        last = format!("the embed helper changed its dimension from {} to {dim}", self.dim);
                        continue;
                    }
                    Err(e) => {
                        last = format!("{e:#}");
                        continue;
                    }
                }
            }
            let id = s.next_id;
            s.next_id += 1;
            let Some(proc) = s.proc.as_mut() else { continue };
            match proc.request(id, kind, texts, self.cfg.request_timeout) {
                Ok(v) => {
                    s.last_used = Instant::now();
                    anyhow::ensure!(v.len() == texts.len(), "the embed helper returned {} vectors for {} texts", v.len(), texts.len());
                    if let Some(bad) = v.iter().find(|v| v.len() != self.dim) {
                        anyhow::bail!("the embed helper returned a vector of {} values, not {}", bad.len(), self.dim);
                    }
                    return Ok(v);
                }
                Err(CallError::Reply(e)) => anyhow::bail!("embed helper: {e}"),
                Err(CallError::Crash(e)) => {
                    if let Some(p) = s.proc.take() {
                        last = format!("{e}{}", p.stderr_tail());
                        p.kill();
                    }
                    if attempt == 0 {
                        tracing::warn!("embed helper crashed ({last}); restarting it once");
                    }
                }
            }
        }
        let error = format!("the embed helper failed twice: {last}");
        s.failed = Some(error.clone());
        anyhow::bail!(error)
    }
}

impl Embedder for HelperEmbedder {
    fn model_id(&self) -> &str {
        &self.cfg.model_id
    }

    fn dim(&self) -> usize {
        self.dim
    }

    fn min_similarity(&self) -> f32 {
        self.cfg.min_similarity
    }

    fn passages(&self, texts: &[&str]) -> anyhow::Result<Vec<Vec<f32>>> {
        if texts.is_empty() {
            return Ok(Vec::new());
        }
        self.call("passage", texts)
    }

    fn query(&self, text: &str) -> anyhow::Result<Vec<f32>> {
        self.call("query", &[text])?.pop().ok_or_else(|| anyhow::anyhow!("the embed helper returned no vector"))
    }
}

impl Drop for HelperEmbedder {
    fn drop(&mut self) {
        if let Some(p) = self.state.get_mut().proc.take() {
            p.kill();
        }
    }
}

/// One running helper process.
struct Proc {
    child: Child,
    stdin: ChildStdin,
    /// stdout lines; disconnected at EOF.
    lines: Receiver<String>,
    stderr: Arc<Mutex<VecDeque<String>>>,
}

#[derive(Deserialize)]
struct Reply {
    id: Option<u64>,
    ready: Option<bool>,
    dim: Option<usize>,
    vectors: Option<Vec<Vec<f32>>>,
    error: Option<String>,
}

impl Proc {
    fn spawn(cfg: &HelperConfig) -> anyhow::Result<(Self, usize)> {
        let mut cmd = if Path::new(NICE).is_file() {
            let mut c = Command::new(NICE);
            c.args(["-n", "10"]).arg(&cfg.exe);
            c
        } else {
            Command::new(&cfg.exe)
        };
        let threads = cfg.threads.to_string();
        cmd.arg("--model").arg(&cfg.model_dir).arg("--threads").arg(&threads);
        for k in THREAD_VARS {
            cmd.env(k, &threads);
        }
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = cmd.spawn().map_err(|e| anyhow::anyhow!("starting the embed helper {}: {e}", cfg.exe.display()))?;
        let (Some(stdin), Some(stdout), Some(stderr)) = (child.stdin.take(), child.stdout.take(), child.stderr.take()) else {
            let _ = child.kill();
            let _ = child.wait();
            anyhow::bail!("the embed helper has no stdio");
        };
        let (tx, lines) = sync_channel::<String>(64);
        let reader = std::thread::Builder::new().name("embed-helper-out".into()).spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { return };
                if tx.send(line).is_err() {
                    return;
                }
            }
        });
        let tail = Arc::new(Mutex::new(VecDeque::new()));
        let t = tail.clone();
        let err_reader = std::thread::Builder::new().name("embed-helper-err".into()).spawn(move || {
            for line in BufReader::new(stderr).lines() {
                let Ok(line) = line else { return };
                tracing::debug!("harness-embed: {line}");
                let mut t = t.lock();
                t.push_back(line);
                if t.len() > STDERR_TAIL {
                    t.pop_front();
                }
            }
        });
        let proc = Self { child, stdin, lines, stderr: tail };
        if let Err(e) = reader.and(err_reader) {
            proc.kill();
            anyhow::bail!("embed helper reader thread: {e}");
        }
        let dim = match proc.lines.recv_timeout(cfg.ready_timeout) {
            Ok(line) => match serde_json::from_str::<Reply>(&line) {
                Ok(Reply { ready: Some(true), dim: Some(dim), .. }) if dim > 0 => dim,
                Ok(Reply { error: Some(e), .. }) => {
                    proc.kill();
                    anyhow::bail!("the embed helper did not start: {e}");
                }
                _ => {
                    let tail = proc.stderr_tail();
                    proc.kill();
                    anyhow::bail!("the embed helper did not start: unexpected line {line:?}{tail}");
                }
            },
            Err(RecvTimeoutError::Timeout) => {
                proc.kill();
                anyhow::bail!("the embed helper did not start within {:?}", cfg.ready_timeout);
            }
            Err(RecvTimeoutError::Disconnected) => {
                let tail = proc.stderr_tail();
                proc.kill();
                anyhow::bail!("the embed helper exited before it was ready{tail}");
            }
        };
        Ok((proc, dim))
    }

    fn request(&mut self, id: u64, kind: &str, texts: &[&str], timeout: Duration) -> Result<Vec<Vec<f32>>, CallError> {
        let mut line = serde_json::to_string(&serde_json::json!({ "id": id, "kind": kind, "texts": texts })).map_err(|e| CallError::Reply(e.to_string()))?;
        line.push('\n');
        self.stdin.write_all(line.as_bytes()).and_then(|()| self.stdin.flush()).map_err(|e| CallError::Crash(format!("writing to the embed helper: {e}")))?;
        let until = Instant::now() + timeout;
        loop {
            let left = until.saturating_duration_since(Instant::now());
            let line = match self.lines.recv_timeout(left) {
                Ok(l) => l,
                Err(RecvTimeoutError::Timeout) => return Err(CallError::Crash(format!("no answer within {timeout:?}"))),
                Err(RecvTimeoutError::Disconnected) => return Err(CallError::Crash("the embed helper exited".into())),
            };
            let reply: Reply = serde_json::from_str(&line).map_err(|e| CallError::Crash(format!("bad line from the embed helper: {e}")))?;
            // An answer to an older request (cannot happen with one request at a time): skip it.
            if reply.id != Some(id) && reply.id != Some(0) {
                continue;
            }
            return match (reply.vectors, reply.error) {
                (Some(v), _) => Ok(v),
                (None, Some(e)) => Err(CallError::Reply(e)),
                (None, None) => Err(CallError::Crash("an answer with no vectors".into())),
            };
        }
    }

    /// The last stderr lines, as a suffix for an error message.
    fn stderr_tail(&self) -> String {
        let t = self.stderr.lock();
        if t.is_empty() { String::new() } else { format!(" (stderr: {})", t.iter().cloned().collect::<Vec<_>>().join(" | ")) }
    }

    fn kill(mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fake helper in sh: ready with dim 3, then one vector per request (it embeds a single
    /// text). The text `crash-once` exits the first time (a marker file in the model dir says it
    /// happened), `crash` always, `fail` answers an error. Each start appends a line to `spawns`
    /// in the model dir.
    const FAKE: &str = r#"#!/bin/sh
dir="$2"
echo started >> "$dir/spawns"
if [ -e "$dir/broken" ]; then echo '{"error":"made-up load failure"}'; exit 1; fi
echo '{"ready":true,"dim":3}'
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/^{"id":\([0-9]*\).*/\1/p')
  case "$line" in
    *'"crash-once"'*) if [ ! -e "$dir/crashed" ]; then touch "$dir/crashed"; echo 'boom' >&2; exit 3; fi ;;
    *'"crash"'*) echo 'boom' >&2; exit 3 ;;
    *'"fail"'*) printf '{"id":%s,"error":"made-up error"}\n' "$id"; continue ;;
  esac
  printf '{"id":%s,"vectors":[[0.6,0.8,0.0]]}\n' "$id"
done
"#;

    fn fake(dir: &Path) -> HelperConfig {
        let exe = dir.join("fake-embed");
        std::fs::write(&exe, FAKE).unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
        HelperConfig { ready_timeout: Duration::from_secs(10), request_timeout: Duration::from_secs(10), ..HelperConfig::new(&exe, dir, "fake@1") }
    }

    fn spawns(dir: &Path) -> usize {
        std::fs::read_to_string(dir.join("spawns")).unwrap_or_default().lines().count()
    }

    #[test]
    fn ready_then_embeds_and_keeps_errors_per_request() {
        let dir = tempfile::tempdir().unwrap();
        let e = HelperEmbedder::start(fake(dir.path())).unwrap();
        assert_eq!((e.dim(), e.model_id()), (3, "fake@1"));
        assert_eq!(e.query("which port").unwrap(), vec![0.6, 0.8, 0.0]);
        assert_eq!(e.passages(&["a passage"]).unwrap(), vec![vec![0.6, 0.8, 0.0]]);
        assert!(e.passages(&[]).unwrap().is_empty());
        // One vector for two texts: refused.
        assert!(e.passages(&["a", "b"]).unwrap_err().to_string().contains("1 vectors for 2 texts"));
        assert!(e.query("fail").unwrap_err().to_string().contains("made-up error"));
        assert!(e.query("still works").is_ok());
        assert_eq!(spawns(dir.path()), 1);
        assert!(e.failed().is_none());
    }

    #[test]
    fn a_crash_restarts_once_then_a_second_crash_fails_for_good() {
        let dir = tempfile::tempdir().unwrap();
        let e = HelperEmbedder::start(fake(dir.path())).unwrap();
        // Crashes once, the restarted helper answers.
        assert_eq!(e.query("crash-once").unwrap(), vec![0.6, 0.8, 0.0]);
        assert_eq!(spawns(dir.path()), 2);
        // Crashes on every try: one restart, then failed.
        let err = e.query("crash").unwrap_err().to_string();
        assert!(err.contains("failed twice") && err.contains("boom"), "{err}");
        assert_eq!(spawns(dir.path()), 3);
        assert!(e.failed().is_some());
        assert!(e.query("ok").is_err());
        assert_eq!(spawns(dir.path()), 3, "a failed embedder starts nothing");
    }

    #[test]
    fn idle_stop_then_the_next_request_starts_it_again() {
        let dir = tempfile::tempdir().unwrap();
        let e = HelperEmbedder::start(HelperConfig { idle: Duration::from_millis(50), ..fake(dir.path()) }).unwrap();
        assert!(e.query("x").is_ok());
        assert!(!e.stop_if_idle(), "used just now");
        std::thread::sleep(Duration::from_millis(80));
        assert!(e.stop_if_idle());
        assert_eq!(e.processes(), (false, 1));
        assert!(e.query("y").is_ok());
        assert_eq!(e.processes(), (true, 2));
        assert_eq!(spawns(dir.path()), 2);
        e.close();
        assert!(!e.processes().0);
        assert!(e.query("z").unwrap_err().to_string().contains("stopped"));
        assert_eq!(spawns(dir.path()), 2);
    }

    #[test]
    fn a_helper_that_cannot_load_reports_its_error() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("broken"), "").unwrap();
        let err = HelperEmbedder::start(fake(dir.path())).err().unwrap().to_string();
        assert!(err.contains("made-up load failure"), "{err}");
        let missing = HelperConfig::new(&dir.path().join("nope"), dir.path(), "m");
        assert!(HelperEmbedder::start(missing).is_err());
    }

    /// The real helper and model (`HARNESS_EMBED_HELPER`, `HARNESS_EMBED_MODEL`): prints scores.
    /// `cargo build --release -p harness-embed`, then
    /// `HARNESS_EMBED_HELPER=$PWD/target/release/harness-embed HARNESS_EMBED_MODEL=<model dir>
    /// cargo test -p harness-core real_helper -- --ignored --nocapture`.
    #[test]
    #[ignore = "needs the real helper and model"]
    fn real_helper_scores() {
        let (Some(exe), Some(model)) = (std::env::var_os("HARNESS_EMBED_HELPER"), std::env::var_os("HARNESS_EMBED_MODEL")) else {
            panic!("set HARNESS_EMBED_HELPER and HARNESS_EMBED_MODEL");
        };
        let started = Instant::now();
        let e = HelperEmbedder::start(HelperConfig::new(Path::new(&exe), Path::new(&model), super::super::install::MODEL_ID)).unwrap();
        println!("start: {:?}, dim {}", started.elapsed(), e.dim());
        // (text, made-up doc it is about). Queries name the doc they are meant to find.
        let docs = [
            "The dev server listens on port 5173; set PORT to change it.",
            "Vite serves the app on localhost:1420 while you run bun run dev.",
            "The release workflow tags the commit and uploads the universal build.",
            "Add a unit test for the parser that splits markdown headings.",
            "Lunch: the bakery around the corner sells good sourdough bread.",
            "SQLite FTS5 ranks rows with BM25 and supports prefix queries.",
            "Rotate the API keys in the vault every ninety days.",
            "Working on it. Done.",
            "The login page crashes when the password field is empty; the stack trace points at the validator.",
            "We moved the CI cache to a bigger runner and builds take four minutes now.",
            "Refactor the sidebar so archived sessions are hidden unless the filter asks for them.",
            "The weather in the mountains was cold and windy all weekend.",
        ];
        let queries = [
            ("which port does the dev server use", &[0usize, 1][..]),
            ("how are search results ranked", &[5]),
            ("bread", &[4]),
            ("rotate credentials", &[6]),
            ("app crashes on sign in", &[8]),
            ("why is the build slow", &[9]),
            ("hide archived items in the list", &[10]),
            ("cutting a new release", &[2]),
            ("tests for markdown", &[3]),
        ];
        let t = Instant::now();
        let texts: Vec<&str> = docs.to_vec();
        let vectors = e.passages(&texts).unwrap();
        println!("passages: {} in {:?}", docs.len(), t.elapsed());
        let (mut related, mut unrelated) = (Vec::new(), Vec::new());
        for (q, want) in queries {
            let t = Instant::now();
            let qv = e.query(q).unwrap();
            println!("query {q:?} in {:?}", t.elapsed());
            let mut scored: Vec<(f32, usize)> = vectors.iter().enumerate().map(|(i, v)| (super::super::embed::dot(&qv, v), i)).collect();
            scored.sort_by(|a, b| b.0.total_cmp(&a.0));
            for (s, i) in scored {
                let hit = want.contains(&i);
                if hit {
                    related.push(s)
                } else {
                    unrelated.push(s)
                }
                println!("  {s:.3} {} {}", if hit { "*" } else { " " }, docs[i]);
            }
        }
        related.sort_by(f32::total_cmp);
        unrelated.sort_by(f32::total_cmp);
        let pct = |v: &[f32], p: f32| v[((v.len() - 1) as f32 * p) as usize];
        println!("related: min {:.3} median {:.3}", related[0], pct(&related, 0.5));
        println!(
            "unrelated: median {:.3} p90 {:.3} p95 {:.3} max {:.3}",
            pct(&unrelated, 0.5),
            pct(&unrelated, 0.9),
            pct(&unrelated, 0.95),
            unrelated[unrelated.len() - 1]
        );
    }
}
