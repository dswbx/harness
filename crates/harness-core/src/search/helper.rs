//! The `harness-embed` helper as an `Embedder` (semantic search, v2): a child process that speaks
//! JSON lines on stdio (protocol in `crates/harness-embed/src/protocol.rs`).
//!
//! - Started with 2 threads (args and the pool env vars) at low CPU priority (`nice -n 10`).
//! - One request at a time: a mutex holds stdin and the reply channel, ids are checked.
//! - A crash (EOF, write error, no reply in time, a line that is not JSON) restarts the helper
//!   once and repeats the request; a second crash in a row fails the embedder for good (the host
//!   makes a new one on retry). An error reply is only that request's error.
//! - A query (the user waits for it) never waits long: it waits at most `query_wait` for the
//!   mutex (the embed worker may hold it for a batch) and `query_timeout` for its answer, and is
//!   not repeated; the search then finds by full text only. A query that gets no answer in time
//!   does not count as a crash (a late answer is skipped by its id).
//! - A query never starts the helper and waits for it: when no process runs (idle stop, crash),
//!   it starts one in the background and fails at once (full text only); a later request takes
//!   that process over. A batch waits for a start in flight, or starts the helper itself.
//! - Idle: `stop_if_idle` ends the process after `idle` without a request; the next request
//!   starts it again (model load is about 50 ms). `close` and drop kill it: `close` also ends a
//!   request in flight at once (it kills the process outside the mutex), and nothing starts again.

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, TryRecvError, TrySendError, sync_channel};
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
/// Longest wait of a query for the helper while a batch runs.
const QUERY_WAIT: Duration = Duration::from_millis(300);
/// Longest wait of a query for its answer (one short text takes about 10 ms).
const QUERY_TIMEOUT: Duration = Duration::from_secs(2);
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
    pub query_wait: Duration,
    pub query_timeout: Duration,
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
            query_wait: QUERY_WAIT,
            query_timeout: QUERY_TIMEOUT,
        }
    }
}

pub struct HelperEmbedder {
    cfg: HelperConfig,
    dim: usize,
    state: Mutex<State>,
    /// Set by `close`: no request is sent and no process started after it.
    closed: AtomicBool,
    /// The running process, outside `state`: `close` kills it while a request holds `state`.
    child: Mutex<Option<SharedChild>>,
    /// A start in the background (a query's): its process once ready. Locked after `state`.
    starting: Mutex<Option<Receiver<Started>>>,
}

type SharedChild = Arc<Mutex<Child>>;
/// A started process and the dimension it reported.
type Started = anyhow::Result<(Proc, usize)>;

struct State {
    proc: Option<Proc>,
    next_id: u64,
    last_used: Instant,
    /// Set after two crashes in a row: every call fails with it.
    failed: Option<String>,
    /// Processes started so far (tests).
    spawns: usize,
}

/// Why a request got no vectors.
enum CallError {
    /// The helper answered with an error: only this request failed.
    Reply(String),
    /// No answer within the timeout.
    Timeout(String),
    /// The process is gone or broken.
    Crash(String),
}

const STOPPED: &str = "the embed helper was stopped";

impl HelperEmbedder {
    /// Starts the helper and waits for its ready line (which gives the dimension).
    pub fn start(cfg: HelperConfig) -> anyhow::Result<Self> {
        let (proc, dim) = Proc::spawn(&cfg)?;
        let child = Some(proc.child.clone());
        let state = State { proc: Some(proc), next_id: 1, last_used: Instant::now(), failed: None, spawns: 1 };
        Ok(Self { cfg, dim, state: Mutex::new(state), closed: AtomicBool::new(false), child: Mutex::new(child), starting: Mutex::new(None) })
    }

    /// For a query: the process a start in the background made, or `None` while one is on its
    /// way (a new one is started when none is).
    fn start_in_background(&self, s: &mut State) -> Option<Started> {
        let mut starting = self.starting.lock();
        // Under the lock `close` takes after it set `closed`: no start is stored after it.
        if self.is_closed() {
            return Some(Err(anyhow::anyhow!(STOPPED)));
        }
        if let Some(rx) = starting.as_ref() {
            match rx.try_recv() {
                Ok(started) => {
                    *starting = None;
                    return Some(started);
                }
                Err(TryRecvError::Empty) => return None,
                Err(TryRecvError::Disconnected) => *starting = None,
            }
        }
        s.spawns += 1;
        let (tx, rx) = sync_channel::<Started>(1);
        let cfg = self.cfg.clone();
        let spawned = std::thread::Builder::new().name("embed-helper-start".into()).spawn(move || {
            // Nobody takes it anymore (closed or dropped): end it.
            if let Err(TrySendError::Full(Ok((p, _))) | TrySendError::Disconnected(Ok((p, _)))) = tx.try_send(Proc::spawn(&cfg)) {
                p.kill();
            }
        });
        match spawned {
            Ok(_) => {
                *starting = Some(rx);
                None
            }
            Err(e) => Some(Err(anyhow::anyhow!("embed helper start thread: {e}"))),
        }
    }

    /// For a batch: waits for a start in the background, else starts the helper here.
    fn start_now(&self, s: &mut State) -> Started {
        let pending = self.starting.lock().take();
        if let Some(Ok(started)) = pending.map(|rx| rx.recv()) {
            return started;
        }
        s.spawns += 1;
        Proc::spawn(&self.cfg)
    }

    /// Ends a process a start in the background made and nobody took (`close`, drop).
    fn drop_started(&self) {
        if let Some(Ok(Ok((p, _)))) = self.starting.lock().take().map(|rx| rx.try_recv()) {
            p.kill();
        }
    }

    /// Takes the process out of `s` and kills it (waits for it to end).
    fn kill_proc(&self, s: &mut State) {
        if let Some(p) = s.proc.take() {
            self.child.lock().take();
            p.kill();
        }
    }

    /// Ends the helper process if no request came for `idle`. Does not wait for a request in
    /// flight. Returns whether it stopped one.
    pub fn stop_if_idle(&self) -> bool {
        let Some(mut s) = self.state.try_lock() else { return false };
        if s.last_used.elapsed() < self.cfg.idle {
            return false;
        }
        if s.proc.is_some() {
            self.kill_proc(&mut s);
        } else if self.starting.lock().is_some() {
            // A query's start nobody took over: ended once ready, or at once if it is.
            self.drop_started();
        } else {
            return false;
        }
        tracing::debug!("embed helper stopped after {:?} idle", self.cfg.idle);
        true
    }

    /// Kills the helper at once, also during a request (which then fails); later calls fail and
    /// start nothing. Does not wait for a request in flight.
    pub fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        if let Some(child) = self.child.lock().take() {
            let _ = child.lock().kill();
        }
        // Reaps it now unless a request holds the state: that request reaps it.
        if let Some(mut s) = self.state.try_lock() {
            self.kill_proc(&mut s);
        }
        self.drop_started();
    }

    fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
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

    /// Sends one request. `query`: the bounded wait of a query (module doc).
    fn call(&self, kind: &str, texts: &[&str], query: bool) -> anyhow::Result<Vec<Vec<f32>>> {
        let mut s =
            if query { self.state.try_lock_for(self.cfg.query_wait).ok_or_else(|| anyhow::anyhow!("the embed helper is busy"))? } else { self.state.lock() };
        if self.is_closed() {
            self.kill_proc(&mut s);
            anyhow::bail!(STOPPED);
        }
        if let Some(e) = &s.failed {
            anyhow::bail!("{e}");
        }
        s.last_used = Instant::now();
        let mut last = String::new();
        // A query is not repeated: the user waits for it.
        let attempts = if query { 1 } else { 2 };
        for attempt in 0..attempts {
            if s.proc.is_none() {
                anyhow::ensure!(!self.is_closed(), STOPPED);
                let started = if query {
                    // The user waits: full text now, the helper for the next query.
                    self.start_in_background(&mut s).ok_or_else(|| anyhow::anyhow!("the embed helper is starting"))?
                } else {
                    self.start_now(&mut s)
                };
                match started {
                    Ok((p, dim)) if dim == self.dim => {
                        *self.child.lock() = Some(p.child.clone());
                        s.proc = Some(p);
                        // `close` came while it started: it may have missed this process.
                        if self.is_closed() {
                            self.kill_proc(&mut s);
                            anyhow::bail!(STOPPED);
                        }
                    }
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
            let timeout = if query { self.cfg.query_timeout } else { self.cfg.request_timeout };
            let Some(proc) = s.proc.as_mut() else { continue };
            match proc.request(id, kind, texts, timeout) {
                Ok(v) => {
                    s.last_used = Instant::now();
                    anyhow::ensure!(v.len() == texts.len(), "the embed helper returned {} vectors for {} texts", v.len(), texts.len());
                    if let Some(bad) = v.iter().find(|v| v.len() != self.dim) {
                        anyhow::bail!("the embed helper returned a vector of {} values, not {}", bad.len(), self.dim);
                    }
                    return Ok(v);
                }
                Err(CallError::Reply(e)) => anyhow::bail!("embed helper: {e}"),
                // A slow query: the helper may still be fine (its late answer is skipped).
                Err(CallError::Timeout(e)) if query => anyhow::bail!("embed helper query: {e}"),
                Err(CallError::Crash(e) | CallError::Timeout(e)) => {
                    if let Some(p) = &s.proc {
                        last = format!("{e}{}", p.stderr_tail());
                    }
                    self.kill_proc(&mut s);
                    anyhow::ensure!(!self.is_closed(), STOPPED);
                    if query {
                        // The next request starts it again; a query does not fail the embedder.
                        anyhow::bail!("embed helper query: {last}");
                    }
                    if attempt == 0 {
                        tracing::warn!("embed helper crashed ({last}); restarting it once");
                    }
                }
            }
        }
        if query {
            anyhow::bail!("embed helper query: {last}");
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
        self.call("passage", texts, false)
    }

    fn query(&self, text: &str) -> anyhow::Result<Vec<f32>> {
        self.call("query", &[text], true)?.pop().ok_or_else(|| anyhow::anyhow!("the embed helper returned no vector"))
    }
}

impl Drop for HelperEmbedder {
    fn drop(&mut self) {
        self.closed.store(true, Ordering::SeqCst);
        if let Some(p) = self.state.get_mut().proc.take() {
            p.kill();
        }
        self.drop_started();
    }
}

/// One running helper process.
struct Proc {
    /// Shared with `HelperEmbedder::child`, so `close` can kill it during a request.
    child: SharedChild,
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
        let proc = Self { child: Arc::new(Mutex::new(child)), stdin, lines, stderr: tail };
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
                Err(RecvTimeoutError::Timeout) => return Err(CallError::Timeout(format!("no answer within {timeout:?}"))),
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

    fn kill(self) {
        let mut child = self.child.lock();
        let _ = child.kill();
        let _ = child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fake helper in sh: ready with dim 3, then one vector per request (it embeds a single
    /// text). `slow` answers after 1 s, `hang` never (until killed). The text `crash-once` exits the first time (a marker file in the model dir says it
    /// happened), `crash` always, `fail` answers an error. Each start appends a line to `spawns`
    /// in the model dir; a file `slow-start` there makes it ready only after 2 s.
    const FAKE: &str = r#"#!/bin/sh
dir="$2"
echo started >> "$dir/spawns"
echo $$ >> "$dir/pids"
if [ -e "$dir/broken" ]; then echo '{"error":"made-up load failure"}'; exit 1; fi
if [ -e "$dir/slow-start" ]; then sleep 2; fi
echo '{"ready":true,"dim":3}'
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/^{"id":\([0-9]*\).*/\1/p')
  case "$line" in
    *'"crash-once"'*) if [ ! -e "$dir/crashed" ]; then touch "$dir/crashed"; echo 'boom' >&2; exit 3; fi ;;
    *'"crash"'*) echo 'boom' >&2; exit 3 ;;
    *'"fail"'*) printf '{"id":%s,"error":"made-up error"}\n' "$id"; continue ;;
    *'"slow"'*) sleep 1 ;;
    *'"hang"'*) exec sleep 30 ;;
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

    /// The pid of each helper started so far.
    fn pids(dir: &Path) -> Vec<String> {
        std::fs::read_to_string(dir.join("pids")).unwrap_or_default().lines().map(str::to_owned).collect()
    }

    fn alive(pid: &str) -> bool {
        Command::new("kill").args(["-0", pid]).stderr(Stdio::null()).status().is_ok_and(|s| s.success())
    }

    /// Waits until `f` holds (at most 10 s).
    fn until(what: &str, f: impl Fn() -> bool) {
        let end = Instant::now() + Duration::from_secs(10);
        while !f() {
            assert!(Instant::now() < end, "timed out: {what}");
            std::thread::sleep(Duration::from_millis(20));
        }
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
        // Crashes once, the restarted helper answers (a batch; a query is not repeated).
        assert_eq!(e.passages(&["crash-once"]).unwrap(), vec![vec![0.6, 0.8, 0.0]]);
        assert_eq!(spawns(dir.path()), 2);
        // Crashes on every try: one restart, then failed.
        let err = e.passages(&["crash"]).unwrap_err().to_string();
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
        assert!(e.passages(&["y"]).is_ok());
        assert_eq!(e.processes(), (true, 2));
        assert_eq!(spawns(dir.path()), 2);
        e.close();
        assert!(!e.processes().0);
        assert!(e.query("z").unwrap_err().to_string().contains("stopped"));
        assert_eq!(spawns(dir.path()), 2);
    }

    #[test]
    fn a_query_waits_only_briefly_for_a_busy_helper() {
        let dir = tempfile::tempdir().unwrap();
        let e = Arc::new(HelperEmbedder::start(HelperConfig { query_wait: Duration::from_millis(100), ..fake(dir.path()) }).unwrap());
        let batch = std::thread::spawn({
            let e = e.clone();
            move || e.passages(&["slow"])
        });
        std::thread::sleep(Duration::from_millis(200));
        let started = Instant::now();
        let err = e.query("which port").unwrap_err().to_string();
        assert!(err.contains("busy"), "{err}");
        assert!(started.elapsed() < Duration::from_millis(600), "{:?}", started.elapsed());
        assert!(batch.join().unwrap().is_ok());
        assert!(e.query("which port").is_ok());
        assert_eq!((spawns(dir.path()), e.failed()), (1, None));
    }

    #[test]
    fn a_slow_query_times_out_without_a_restart_or_failure() {
        let dir = tempfile::tempdir().unwrap();
        let e = HelperEmbedder::start(HelperConfig { query_timeout: Duration::from_millis(200), ..fake(dir.path()) }).unwrap();
        let started = Instant::now();
        assert!(e.query("slow").is_err());
        assert!(started.elapsed() < Duration::from_millis(900), "{:?}", started.elapsed());
        // The late answer is skipped; the same process answers the next request.
        assert_eq!(e.passages(&["after"]).unwrap(), vec![vec![0.6, 0.8, 0.0]]);
        assert_eq!((spawns(dir.path()), e.failed()), (1, None));
        // A query to a crashed helper fails alone; the next request starts it again.
        assert!(e.query("crash").is_err());
        assert!(e.failed().is_none());
        assert!(e.passages(&["ok"]).is_ok());
        assert_eq!(spawns(dir.path()), 2);
    }

    /// Asks `query` until it gets a vector (the helper started in the background).
    fn query_until_ok(e: &HelperEmbedder, text: &str) {
        let until = Instant::now() + Duration::from_secs(20);
        while e.query(text).is_err() {
            assert!(Instant::now() < until, "the helper never started");
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    #[test]
    fn a_query_does_not_wait_for_a_start_but_starts_the_helper_for_the_next_one() {
        let dir = tempfile::tempdir().unwrap();
        let e = HelperEmbedder::start(HelperConfig { idle: Duration::ZERO, ..fake(dir.path()) }).unwrap();
        assert!(e.stop_if_idle());
        std::fs::write(dir.path().join("slow-start"), "").unwrap();
        let started = Instant::now();
        let err = e.query("which port").unwrap_err().to_string();
        assert!(started.elapsed() < Duration::from_millis(1500), "{:?}", started.elapsed());
        assert!(err.contains("starting"), "{err}");
        // Asked again while it starts: still at once, and no second start.
        assert!(e.query("which port").unwrap_err().to_string().contains("starting"));
        query_until_ok(&e, "which port");
        assert_eq!((spawns(dir.path()), e.processes(), e.failed()), (2, (true, 2), None));
    }

    #[test]
    fn a_batch_takes_over_the_start_a_query_began() {
        let dir = tempfile::tempdir().unwrap();
        let e = HelperEmbedder::start(HelperConfig { idle: Duration::ZERO, ..fake(dir.path()) }).unwrap();
        assert!(e.stop_if_idle());
        std::fs::write(dir.path().join("slow-start"), "").unwrap();
        assert!(e.query("which port").is_err());
        // Waits for that start instead of starting a second helper.
        assert_eq!(e.passages(&["a passage"]).unwrap(), vec![vec![0.6, 0.8, 0.0]]);
        assert_eq!((spawns(dir.path()), e.processes()), (2, (true, 2)));
    }

    #[test]
    fn close_ends_a_start_in_the_background() {
        let dir = tempfile::tempdir().unwrap();
        let e = HelperEmbedder::start(HelperConfig { idle: Duration::ZERO, ..fake(dir.path()) }).unwrap();
        assert!(e.stop_if_idle());
        std::fs::write(dir.path().join("slow-start"), "").unwrap();
        assert!(e.query("which port").is_err());
        e.close();
        assert!(e.query("which port").unwrap_err().to_string().contains("stopped"));
        assert!(e.passages(&["a passage"]).unwrap_err().to_string().contains("stopped"));
        assert_eq!(e.processes(), (false, 2));
        until("the started helper wrote its pid", || pids(dir.path()).len() == 2);
        let pid = pids(dir.path())[1].clone();
        until("the started helper is gone", || !alive(&pid));
    }

    #[test]
    fn a_helper_a_query_started_is_stopped_when_idle() {
        let dir = tempfile::tempdir().unwrap();
        let e = HelperEmbedder::start(HelperConfig { idle: Duration::ZERO, ..fake(dir.path()) }).unwrap();
        assert!(e.stop_if_idle());
        // Its start finished, and nobody asked again.
        assert!(e.query("which port").is_err());
        until("the started helper wrote its pid", || pids(dir.path()).len() == 2);
        let pid = pids(dir.path())[1].clone();
        std::thread::sleep(Duration::from_millis(500));
        assert!(alive(&pid));
        assert!(e.stop_if_idle());
        until("the started helper is gone", || !alive(&pid));
        // Its start still in flight: ended once ready.
        std::fs::write(dir.path().join("slow-start"), "").unwrap();
        assert!(e.query("which port").is_err());
        assert!(e.stop_if_idle());
        until("the second helper wrote its pid", || pids(dir.path()).len() == 3);
        let pid = pids(dir.path())[2].clone();
        until("the second helper is gone", || !alive(&pid));
        assert_eq!(e.processes(), (false, 3));
    }

    #[test]
    fn close_ends_a_request_in_flight_at_once_and_starts_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let e = Arc::new(HelperEmbedder::start(fake(dir.path())).unwrap());
        let batch = std::thread::spawn({
            let e = e.clone();
            move || e.passages(&["hang"])
        });
        std::thread::sleep(Duration::from_millis(200));
        let started = Instant::now();
        e.close();
        let err = batch.join().unwrap().unwrap_err().to_string();
        assert!(started.elapsed() < Duration::from_secs(2), "{:?}", started.elapsed());
        assert!(err.contains("stopped"), "{err}");
        assert_eq!(spawns(dir.path()), 1, "no restart after close");
        assert_eq!(e.processes(), (false, 1));
        assert!(e.failed().is_none());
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
