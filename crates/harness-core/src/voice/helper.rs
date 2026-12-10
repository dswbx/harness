//! The `harness-voice` helper (ADR 0044): a child process that turns speech into text. It speaks
//! JSON lines on stdio (protocol in `crates/harness-voice-helper/src/protocol.rs`): requests
//! `load`, `start`, `audio`, `stop`, `cancel`; output lines `ready`, `decision`, `stopped`,
//! `error`. Many recordings can share one process; each line names its recording.
//!
//! - Started on the first recording with `nice -n 5` (lower than the app, higher than the embed
//!   helper: the user waits for live text) and `--threads 4`. It loads the models at once.
//! - Writes go through a writer thread, so sending audio never blocks the caller, also while the
//!   models load (the lines wait in the queue).
//! - A reader thread sends each output line to the listener of its recording.
//! - A crash (the process exits) ends the recordings it had: each listener gets `Exited`. The
//!   next recording starts the helper again. A second crash in a row (no recording stopped well
//!   in between) fails the helper for good: the host makes a new one on Retry.
//! - Idle: `stop_if_idle` ends the process after `idle` without a request while no recording
//!   runs (the models use about 1 GB). `close` and drop kill it.

use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::time::{Duration, Instant};

use base64::Engine;
use harness_voice::{Decision, PipelineConfig};
use parking_lot::Mutex;
use serde::Deserialize;

/// Threads of the speech model (the helper's default).
pub const THREADS: usize = 4;
const NICE: &str = "/usr/bin/nice";
/// Stop the helper after this long without a request (and no recording running).
pub const IDLE: Duration = Duration::from_secs(10 * 60);
/// stderr lines kept for error messages.
const STDERR_TAIL: usize = 20;
const STOPPED: &str = "the voice helper was stopped";

#[derive(Debug, Clone)]
pub struct HelperConfig {
    pub exe: PathBuf,
    /// `<data dir>/models/` (the helper finds both models in it).
    pub models_dir: PathBuf,
    pub threads: usize,
    pub idle: Duration,
}

impl HelperConfig {
    pub fn new(exe: &Path, models_dir: &Path) -> Self {
        Self { exe: exe.to_owned(), models_dir: models_dir.to_owned(), threads: THREADS, idle: IDLE }
    }
}

/// What the helper loaded (its `ready` line).
#[derive(Debug, Clone, PartialEq, Eq, Default, Deserialize)]
#[serde(default)]
pub struct Loaded {
    pub asr: String,
    pub vad: String,
    pub provider: String,
    pub threads: u32,
    pub ort: String,
}

/// What the helper says about one recording.
#[derive(Debug, Clone, PartialEq)]
pub enum HelperEvent {
    Decision(Decision),
    /// An error line for this recording (a bad request, the models did not load).
    Error(String),
    /// The answer to `stop`: every decision came before it.
    Stopped {
        duration_ms: u64,
    },
    /// The process ended before the recording stopped.
    Exited(String),
}

pub type Listener = Arc<dyn Fn(HelperEvent) + Send + Sync>;

/// One output line (the helper's `Out`).
#[derive(Deserialize)]
#[serde(tag = "ev", rename_all = "snake_case")]
enum Out {
    Ready {
        models: Loaded,
        /// How long the models took to load (0 when they were loaded already).
        #[serde(default)]
        load_ms: u64,
    },
    Decision {
        id: String,
        d: Decision,
    },
    Stopped {
        id: String,
        #[serde(default)]
        duration_ms: u64,
    },
    Error {
        #[serde(default)]
        id: Option<String>,
        message: String,
    },
    #[serde(other)]
    Unknown,
}

/// What a process and its reader thread share.
#[derive(Default)]
struct ProcShared {
    listeners: Mutex<HashMap<String, Listener>>,
    loaded: Mutex<Option<Loaded>>,
    /// An error line without a recording (the models did not load).
    load_error: Mutex<Option<String>>,
    /// Set when the process ended: why. Checked under `listeners`, so no listener is added after.
    exited: Mutex<Option<String>>,
    /// We killed it (idle, close): not a crash.
    killed: AtomicBool,
    /// A recording stopped well on this process.
    ok: AtomicBool,
    stderr: Mutex<VecDeque<String>>,
}

impl ProcShared {
    fn stderr_tail(&self) -> String {
        let t = self.stderr.lock();
        if t.is_empty() { String::new() } else { format!(" (stderr: {})", t.iter().cloned().collect::<Vec<_>>().join(" | ")) }
    }

    fn listener(&self, id: &str) -> Option<Listener> {
        self.listeners.lock().get(id).cloned()
    }
}

struct Proc {
    child: Arc<Mutex<Child>>,
    /// Lines for stdin; the writer thread writes them in order.
    tx: Sender<String>,
    shared: Arc<ProcShared>,
}

impl Proc {
    fn spawn(cfg: &HelperConfig) -> anyhow::Result<Self> {
        let mut cmd = if Path::new(NICE).is_file() {
            let mut c = Command::new(NICE);
            c.args(["-n", "5"]).arg(&cfg.exe);
            c
        } else {
            Command::new(&cfg.exe)
        };
        cmd.arg("serve").arg("--models").arg(&cfg.models_dir).arg("--threads").arg(cfg.threads.to_string());
        cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = cmd.spawn().map_err(|e| anyhow::anyhow!("starting the voice helper {}: {e}", cfg.exe.display()))?;
        tracing::info!(pid = child.id(), exe = %cfg.exe.display(), threads = cfg.threads, "voice helper started");
        let (Some(mut stdin), Some(stdout), Some(stderr)) = (child.stdin.take(), child.stdout.take(), child.stderr.take()) else {
            let _ = child.kill();
            let _ = child.wait();
            anyhow::bail!("the voice helper has no stdio");
        };
        let shared = Arc::new(ProcShared::default());
        let child = Arc::new(Mutex::new(child));
        let kill = |child: &Arc<Mutex<Child>>| {
            let mut c = child.lock();
            let _ = c.kill();
            let _ = c.wait();
        };

        let (tx, rx) = channel::<String>();
        let writer = std::thread::Builder::new().name("voice-helper-in".into()).spawn(move || {
            for line in rx {
                if stdin.write_all(line.as_bytes()).and_then(|()| stdin.write_all(b"\n")).and_then(|()| stdin.flush()).is_err() {
                    return;
                }
            }
        });
        let sh = shared.clone();
        let reader = std::thread::Builder::new().name("voice-helper-out".into()).spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                route(&sh, &line);
            }
            // EOF: the process ended (or we killed it).
            let why = if sh.killed.load(Ordering::SeqCst) { STOPPED.to_owned() } else { format!("the voice helper exited{}", sh.stderr_tail()) };
            if !sh.killed.load(Ordering::SeqCst) {
                tracing::warn!("voice helper ended by itself: {why}");
            }
            let listeners: Vec<Listener> = {
                let mut l = sh.listeners.lock();
                *sh.exited.lock() = Some(why.clone());
                l.drain().map(|(_, f)| f).collect()
            };
            for f in listeners {
                f(HelperEvent::Exited(why.clone()));
            }
        });
        let sh = shared.clone();
        let err_reader = std::thread::Builder::new().name("voice-helper-err".into()).spawn(move || {
            for line in BufReader::new(stderr).lines() {
                let Ok(line) = line else { return };
                tracing::debug!("harness-voice: {line}");
                let mut t = sh.stderr.lock();
                t.push_back(line);
                if t.len() > STDERR_TAIL {
                    t.pop_front();
                }
            }
        });
        if let Err(e) = writer.and(reader).and(err_reader) {
            shared.killed.store(true, Ordering::SeqCst);
            kill(&child);
            anyhow::bail!("voice helper thread: {e}");
        }
        let proc = Self { child, tx, shared };
        // Load the models now: the first audio waits in the queue meanwhile.
        proc.send(serde_json::json!({ "op": "load" }))?;
        Ok(proc)
    }

    fn send(&self, line: serde_json::Value) -> anyhow::Result<()> {
        self.tx.send(line.to_string()).map_err(|_| anyhow::anyhow!("the voice helper is not running"))
    }

    fn exited(&self) -> Option<String> {
        self.shared.exited.lock().clone()
    }

    fn kill(&self) {
        self.shared.killed.store(true, Ordering::SeqCst);
        let mut c = self.child.lock();
        let _ = c.kill();
        let _ = c.wait();
    }
}

/// Sends one output line to its listener.
fn route(sh: &ProcShared, line: &str) {
    let out = match serde_json::from_str::<Out>(line) {
        Ok(o) => o,
        Err(e) => {
            tracing::warn!("voice helper: a line that is not JSON ({e})");
            return;
        }
    };
    match out {
        Out::Ready { models, load_ms } => {
            tracing::info!(
                asr = models.asr,
                vad = models.vad,
                provider = models.provider,
                threads = models.threads,
                ort = models.ort,
                load_ms,
                "voice helper loaded the models"
            );
            *sh.load_error.lock() = None;
            *sh.loaded.lock() = Some(models);
        }
        Out::Decision { id, d } => {
            if let Some(f) = sh.listener(&id) {
                f(HelperEvent::Decision(d));
            }
        }
        Out::Stopped { id, duration_ms } => {
            sh.ok.store(true, Ordering::SeqCst);
            let f = sh.listeners.lock().remove(&id);
            if let Some(f) = f {
                f(HelperEvent::Stopped { duration_ms });
            }
        }
        Out::Error { id: Some(id), message } => {
            tracing::warn!(recording = id, "voice helper error: {message}");
            if let Some(f) = sh.listener(&id) {
                f(HelperEvent::Error(message));
            }
        }
        Out::Error { id: None, message } => {
            tracing::warn!("voice helper error: {message}");
            *sh.load_error.lock() = Some(message);
        }
        Out::Unknown => {}
    }
}

struct State {
    proc: Option<Proc>,
    /// Crashes in a row (reset when a recording stops well).
    crashes: u32,
    /// Set after two crashes in a row: every start fails with it.
    failed: Option<String>,
    last_used: Instant,
    spawns: usize,
    closed: bool,
}

pub struct VoiceHelper {
    cfg: HelperConfig,
    state: Mutex<State>,
}

impl VoiceHelper {
    /// Starts nothing yet: the first recording starts the process.
    pub fn new(cfg: HelperConfig) -> Self {
        Self { cfg, state: Mutex::new(State { proc: None, crashes: 0, failed: None, last_used: Instant::now(), spawns: 0, closed: false }) }
    }

    /// Drops a process that ended and counts the crash.
    fn reap(&self, s: &mut State) {
        let Some(p) = &s.proc else { return };
        let Some(why) = p.exited() else { return };
        let crashed = !p.shared.killed.load(Ordering::SeqCst);
        if crashed {
            s.crashes = if p.shared.ok.load(Ordering::SeqCst) { 1 } else { s.crashes + 1 };
            tracing::warn!("voice helper crashed: {why}");
            if s.crashes >= 2 {
                s.failed = Some(format!("the voice helper failed twice: {why}"));
            }
        }
        if let Some(p) = s.proc.take() {
            p.kill();
        }
    }

    /// The running process, started if none runs.
    fn ensure(&self, s: &mut State) -> anyhow::Result<()> {
        anyhow::ensure!(!s.closed, STOPPED);
        self.reap(s);
        if let Some(e) = &s.failed {
            anyhow::bail!("{e}");
        }
        if s.proc.is_none() {
            s.spawns += 1;
            match Proc::spawn(&self.cfg) {
                Ok(p) => s.proc = Some(p),
                Err(e) => {
                    s.crashes += 1;
                    if s.crashes >= 2 {
                        s.failed = Some(format!("the voice helper failed twice: {e:#}"));
                    }
                    return Err(e);
                }
            }
        }
        Ok(())
    }

    /// Starts a recording on the helper; its output goes to `listener`.
    pub fn start(&self, id: &str, config: &PipelineConfig, hotwords: &[String], listener: Listener) -> anyhow::Result<()> {
        let mut s = self.state.lock();
        self.ensure(&mut s)?;
        s.last_used = Instant::now();
        let Some(p) = &s.proc else { anyhow::bail!(STOPPED) };
        {
            let mut l = p.shared.listeners.lock();
            if let Some(why) = p.shared.exited.lock().clone() {
                anyhow::bail!("{why}");
            }
            l.insert(id.to_owned(), listener);
        }
        p.send(serde_json::json!({ "op": "start", "id": id, "config": config, "hotwords": hotwords }))
    }

    /// The process that runs recording `id`.
    fn with_rec<R>(&self, id: &str, f: impl FnOnce(&Proc) -> anyhow::Result<R>) -> anyhow::Result<R> {
        let mut s = self.state.lock();
        s.last_used = Instant::now();
        let Some(p) = &s.proc else { anyhow::bail!(STOPPED) };
        anyhow::ensure!(p.shared.listeners.lock().contains_key(id), "the voice helper does not run recording {id}");
        f(p)
    }

    /// Audio of a recording: s16le bytes starting at sample `first_sample`.
    pub fn audio(&self, id: &str, first_sample: u64, pcm: &[u8]) -> anyhow::Result<()> {
        let pcm = base64::engine::general_purpose::STANDARD.encode(pcm);
        self.with_rec(id, |p| p.send(serde_json::json!({ "op": "audio", "id": id, "first_sample": first_sample, "pcm": pcm })))
    }

    /// Asks the helper to finish a recording: the listener gets the last decisions, then `Stopped`.
    pub fn stop(&self, id: &str) -> anyhow::Result<()> {
        self.with_rec(id, |p| p.send(serde_json::json!({ "op": "stop", "id": id })))
    }

    /// Drops a recording without decoding. Its listener gets nothing more.
    pub fn cancel(&self, id: &str) {
        let s = self.state.lock();
        if let Some(p) = &s.proc
            && p.shared.listeners.lock().remove(id).is_some()
        {
            let _ = p.send(serde_json::json!({ "op": "cancel", "id": id }));
        }
    }

    /// What the running helper loaded, once it said so.
    pub fn loaded(&self) -> Option<Loaded> {
        self.state.lock().proc.as_ref().and_then(|p| p.shared.loaded.lock().clone())
    }

    /// Why the helper cannot be used: two crashes in a row, or the models did not load.
    pub fn failed(&self) -> Option<String> {
        let mut s = self.state.lock();
        self.reap(&mut s);
        s.failed.clone().or_else(|| s.proc.as_ref().and_then(|p| p.shared.load_error.lock().clone()))
    }

    /// Ends the process if no recording runs and no request came for `idle`. Returns whether it
    /// stopped one.
    pub fn stop_if_idle(&self) -> bool {
        let Some(mut s) = self.state.try_lock() else { return false };
        self.reap(&mut s);
        let busy = s.proc.as_ref().is_some_and(|p| !p.shared.listeners.lock().is_empty());
        if busy || s.last_used.elapsed() < self.cfg.idle {
            return false;
        }
        let Some(p) = s.proc.take() else { return false };
        p.kill();
        tracing::info!("voice helper stopped after {:?} idle", self.cfg.idle);
        true
    }

    /// Kills the helper at once; later starts fail. Running recordings get `Exited`.
    pub fn close(&self) {
        let mut s = self.state.lock();
        s.closed = true;
        if let Some(p) = s.proc.take() {
            tracing::info!("voice helper stopped (voice off or app quit)");
            p.kill();
        }
    }

    /// Whether a process runs now, and how many were started (tests, diagnostics).
    pub fn processes(&self) -> (bool, usize) {
        let mut s = self.state.lock();
        self.reap(&mut s);
        (s.proc.is_some(), s.spawns)
    }
}

impl Drop for VoiceHelper {
    fn drop(&mut self) {
        if let Some(p) = self.state.get_mut().proc.take() {
            p.kill();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::Receiver;

    /// A fake helper in sh: answers `start` with one partial and one final decision, `stop` with
    /// `stopped`. A recording id `crash` makes it exit. `load` with a file `broken` in the models
    /// dir answers a load error.
    const FAKE: &str = r#"#!/bin/sh
dir="$3"
echo started >> "$dir/spawns"
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
  case "$line" in
    *'"op":"load"'*)
      if [ -e "$dir/broken" ]; then echo '{"ev":"error","message":"load: made-up failure"}'; continue; fi
      echo '{"ev":"ready","models":{"asr":"made-up@1","vad":"energy","provider":"cpu","threads":1,"ort":"-"},"load_ms":1}' ;;
    *'"op":"start"'*)
      if [ "$id" = "crash" ]; then echo 'boom' >&2; exit 3; fi ;;
    *'"op":"audio"'*)
      printf '{"ev":"decision","id":"%s","d":{"k":"partial","utt":1,"t":100,"from":0,"to":100,"decode_ms":5,"text":"made up"}}\n' "$id" ;;
    *'"op":"stop"'*)
      printf '{"ev":"decision","id":"%s","d":{"k":"final","utt":1,"t":200,"start":0,"end":200,"decode_ms":5,"text":"made up","words":[]}}\n' "$id"
      printf '{"ev":"stopped","id":"%s","duration_ms":200}\n' "$id" ;;
  esac
done
"#;

    fn fake(dir: &Path) -> HelperConfig {
        let exe = dir.join("fake-voice");
        std::fs::write(&exe, FAKE).unwrap();
        crate::search::install::set_executable(&exe).unwrap();
        HelperConfig::new(&exe, dir)
    }

    fn listener() -> (Listener, Receiver<HelperEvent>) {
        let (tx, rx) = channel();
        let tx = Mutex::new(tx);
        (Arc::new(move |e| drop(tx.lock().send(e))), rx)
    }

    fn next(rx: &Receiver<HelperEvent>) -> HelperEvent {
        rx.recv_timeout(Duration::from_secs(5)).expect("an event")
    }

    #[test]
    fn a_recording_gets_its_decisions_then_stopped() {
        let dir = tempfile::tempdir().unwrap();
        let h = VoiceHelper::new(fake(dir.path()));
        assert_eq!(h.processes(), (false, 0));
        let (l, rx) = listener();
        h.start("rec_a", &PipelineConfig::default(), &["Login".into()], l).unwrap();
        h.audio("rec_a", 0, &[0, 0, 1, 0]).unwrap();
        assert!(matches!(next(&rx), HelperEvent::Decision(Decision::Partial { utt: 1, .. })));
        h.stop("rec_a").unwrap();
        assert!(matches!(next(&rx), HelperEvent::Decision(Decision::Final { .. })));
        assert_eq!(next(&rx), HelperEvent::Stopped { duration_ms: 200 });
        assert_eq!(h.loaded().map(|l| l.asr), Some("made-up@1".into()));
        // The recording is gone from the helper.
        assert!(h.audio("rec_a", 0, &[0, 0]).is_err());
        assert_eq!(h.failed(), None);
        assert_eq!(h.processes(), (true, 1));
        h.close();
        assert!(h.start("rec_b", &PipelineConfig::default(), &[], listener().0).is_err());
        assert!(!h.processes().0);
    }

    #[test]
    fn a_crash_ends_the_recording_restarts_once_then_fails() {
        let dir = tempfile::tempdir().unwrap();
        let h = VoiceHelper::new(fake(dir.path()));
        let (l, rx) = listener();
        h.start("crash", &PipelineConfig::default(), &[], l).unwrap();
        assert!(matches!(next(&rx), HelperEvent::Exited(why) if why.contains("exited")));
        // Restarted once.
        let (l, rx) = listener();
        h.start("crash", &PipelineConfig::default(), &[], l).unwrap();
        assert!(matches!(next(&rx), HelperEvent::Exited(_)));
        assert!(h.failed().is_some_and(|e| e.contains("failed twice")));
        assert!(h.start("rec_ok", &PipelineConfig::default(), &[], listener().0).is_err());
        assert_eq!(h.processes(), (false, 2));
    }

    #[test]
    fn idle_stops_only_without_a_recording_and_a_load_error_shows() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = HelperConfig { idle: Duration::ZERO, ..fake(dir.path()) };
        let h = VoiceHelper::new(cfg);
        let (l, rx) = listener();
        h.start("rec_a", &PipelineConfig::default(), &[], l).unwrap();
        assert!(!h.stop_if_idle(), "a recording runs");
        h.cancel("rec_a");
        assert!(h.stop_if_idle());
        assert!(rx.recv_timeout(Duration::from_millis(200)).is_err(), "a cancelled recording hears nothing");
        assert_eq!(h.failed(), None, "an idle stop is not a crash");

        std::fs::write(dir.path().join("broken"), "").unwrap();
        h.start("rec_b", &PipelineConfig::default(), &[], listener().0).unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while h.failed().is_none() {
            assert!(Instant::now() < deadline, "no load error");
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(h.failed().as_deref(), Some("load: made-up failure"));
        assert_eq!(h.processes(), (true, 2));
    }
}
