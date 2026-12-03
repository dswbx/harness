//! The user's Terminal per Session (ADR 0017): a PTY running the login shell in the Workspace Folder.
//! Output is a live byte stream to attached Frontends, not Session Log events: it is large, and
//! it is the user's, not something the Agent did. A replay buffer lets a reloaded view redraw.
//!
//! Speed: a reader thread feeds a flush thread that coalesces bursts into one message, and the
//! flush thread stops while Frontends have more than `HIGH_WATER` unacknowledged bytes, which
//! blocks the reader and so the program writing (`yes`, `cat big.log`) instead of the UI.

use parking_lot::{Condvar, Mutex};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, SyncSender};
use std::time::{Duration, Instant};

use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize};

use crate::api::{SessionId, TerminalInfo};

/// What attached Frontends receive.
pub enum TerminalOutput<'a> {
    /// Sent once on attach (may be empty): earlier output for a new view to redraw. It contains
    /// the shell's old terminal queries; a view must not answer them, or the answers reach the
    /// shell as typed input.
    Replay(&'a [u8]),
    Data(&'a [u8]),
    /// The shell ended; the next attach starts a new one.
    Exit(Option<u32>),
}

/// Returns `false` to detach.
pub type TerminalSink = Box<dyn Fn(TerminalOutput) -> bool + Send + Sync>;

/// Bytes kept for a view that attaches later.
const REPLAY: usize = 512 * 1024;
/// Unacknowledged bytes before output pauses.
const HIGH_WATER: usize = 1024 * 1024;
/// A Frontend that stops acknowledging (closed mid-write) stalls output at most this long.
const ACK_TIMEOUT: Duration = Duration::from_secs(2);
/// Minimum time between messages while output streams.
const COALESCE: Duration = Duration::from_millis(4);
const MAX_MESSAGE: usize = 256 * 1024;

/// A tab: lives until closed. `term` is the running shell, if any.
struct Slot {
    id: u32,
    term: Option<Arc<Terminal>>,
    /// The tab's title while it shows a command started by `run` (until a shell replaces it).
    label: Option<String>,
}

#[derive(Default)]
struct Session {
    next: u32,
    slots: Vec<Slot>,
}

impl Session {
    fn add(&mut self) -> u32 {
        self.next += 1;
        self.slots.push(Slot { id: self.next, term: None, label: None });
        self.next
    }
}

type Changed = Arc<dyn Fn(&str) + Send + Sync>;

/// Called once when a command started by `run` ends: its exit code (`None` if it could not be
/// read), and whether it ended on its own (`false`: its tab was closed or killed).
pub type ExitHook = Box<dyn FnOnce(Option<u32>, bool) + Send>;

/// Several Terminals per Session, keyed by a per-Session id (1, 2, ...). The first exists implicitly.
#[derive(Default, Clone)]
pub struct Terminals {
    map: Arc<Mutex<HashMap<SessionId, Session>>>,
    /// Called with the Session id when its tabs open, close or a shell starts or exits.
    changed: Option<Changed>,
}

impl Terminals {
    pub fn new(changed: impl Fn(&str) + Send + Sync + 'static) -> Self {
        Self { map: Default::default(), changed: Some(Arc::new(changed)) }
    }

    fn notify(&self, session_id: &str) {
        if let Some(f) = &self.changed {
            f(session_id);
        }
    }

    /// The Session's tabs (a first one is created if there are none).
    pub fn list(&self, session_id: &str) -> Vec<TerminalInfo> {
        let slots: Vec<(u32, Option<Arc<Terminal>>, Option<String>)> = {
            let mut map = self.map.lock();
            let s = map.entry(session_id.to_owned()).or_default();
            if s.slots.is_empty() {
                s.add();
            }
            s.slots.iter().map(|x| (x.id, x.term.clone(), x.label.clone())).collect()
        };
        slots
            .into_iter()
            .enumerate()
            .map(|(i, (id, term, label))| {
                let n = i + 1;
                match (term, label) {
                    (term, Some(title)) => TerminalInfo { id, title, running: term.is_some(), busy: term.is_some() },
                    (None, None) => TerminalInfo { id, title: format!("{} {n}", default_shell_name()), running: false, busy: false },
                    (Some(t), None) => {
                        let (name, busy) = t.foreground();
                        TerminalInfo { id, title: if busy { name } else { format!("{name} {n}") }, running: true, busy }
                    }
                }
            })
            .collect()
    }

    /// A new tab; its shell starts on the first attach.
    pub fn open(&self, session_id: &str) -> u32 {
        let id = {
            let mut map = self.map.lock();
            let s = map.entry(session_id.to_owned()).or_default();
            if s.slots.is_empty() {
                s.add();
            }
            s.add()
        };
        self.notify(session_id);
        id
    }

    /// A new tab running `cmd` now (not the login shell), titled `label`. Its output is kept for
    /// views that attach later; `on_exit` runs once when it ends. After it ends, the tab is an
    /// ordinary one: the next attach starts a shell.
    pub fn run(&self, session_id: &str, label: &str, cmd: CommandBuilder, on_exit: ExitHook) -> anyhow::Result<u32> {
        let id = {
            // Spawned under the lock, as in `attach`: a command that ends at once finds its slot set.
            let mut map = self.map.lock();
            let s = map.entry(session_id.to_owned()).or_default();
            if s.slots.is_empty() {
                s.add();
            }
            let id = s.add();
            match self.spawn(session_id, id, cmd, 80, 24, Some(on_exit)) {
                Ok(t) => {
                    if let Some(slot) = s.slots.iter_mut().find(|x| x.id == id) {
                        slot.term = Some(t);
                        slot.label = Some(label.to_owned());
                    }
                    id
                }
                Err(e) => {
                    s.slots.retain(|x| x.id != id);
                    return Err(e);
                }
            }
        };
        self.notify(session_id);
        Ok(id)
    }

    /// Kills the tab's shell and removes the tab.
    pub fn close(&self, session_id: &str, terminal_id: u32) {
        let term = {
            let mut map = self.map.lock();
            let Some(s) = map.get_mut(session_id) else { return };
            let Some(i) = s.slots.iter().position(|x| x.id == terminal_id) else { return };
            s.slots.remove(i).term
        };
        if let Some(t) = term {
            let _ = t.killer.lock().kill();
        }
        self.notify(session_id);
    }

    /// Attaches to the tab's Terminal, starting a shell in `folder` if none runs. The sink
    /// first gets `Replay`, then live output.
    pub fn attach(&self, session_id: &str, terminal_id: u32, folder: &Path, cols: u16, rows: u16, sink: TerminalSink) -> anyhow::Result<u64> {
        let (term, started) = {
            let mut map = self.map.lock();
            let s = map.entry(session_id.to_owned()).or_default();
            if s.slots.is_empty() {
                s.add();
            }
            let slot = s.slots.iter_mut().find(|x| x.id == terminal_id).ok_or_else(|| anyhow::anyhow!("no terminal {terminal_id}"))?;
            match &slot.term {
                Some(t) => (t.clone(), false),
                None => {
                    let t = self.spawn(session_id, terminal_id, shell(folder), cols, rows, None)?;
                    slot.term = Some(t.clone());
                    slot.label = None;
                    (t, true)
                }
            }
        };
        if started {
            self.notify(session_id);
        }
        term.resize(cols, rows)?;
        Ok(term.attach(sink))
    }

    pub fn detach(&self, session_id: &str, terminal_id: u32, id: u64) {
        if let Some(t) = self.get(session_id, terminal_id) {
            t.detach(id);
        }
    }

    pub fn input(&self, session_id: &str, terminal_id: u32, data: &[u8]) -> anyhow::Result<()> {
        let t = self.get(session_id, terminal_id).ok_or_else(|| anyhow::anyhow!("no terminal {terminal_id} for {session_id}"))?;
        // Queued in call order; the writer thread writes them in that order.
        t.input.lock().send(data.to_vec()).map_err(|_| anyhow::anyhow!("terminal {terminal_id} for {session_id} has ended"))
    }

    pub fn resize(&self, session_id: &str, terminal_id: u32, cols: u16, rows: u16) -> anyhow::Result<()> {
        match self.get(session_id, terminal_id) {
            Some(t) => t.resize(cols, rows),
            None => Ok(()),
        }
    }

    /// A Frontend has drawn `bytes` of output.
    pub fn ack(&self, session_id: &str, terminal_id: u32, bytes: usize) {
        if let Some(t) = self.get(session_id, terminal_id) {
            let mut n = t.unacked.0.lock();
            *n = n.saturating_sub(bytes);
            t.unacked.1.notify_all();
        }
    }

    /// Ends the tab's shell; the tab stays and the next attach starts a new one.
    pub fn kill(&self, session_id: &str, terminal_id: u32) {
        let term = {
            let mut map = self.map.lock();
            let slot = map.get_mut(session_id).and_then(|s| s.slots.iter_mut().find(|x| x.id == terminal_id));
            slot.and_then(|x| x.term.take())
        };
        if let Some(t) = term {
            let _ = t.killer.lock().kill();
            self.notify(session_id);
        }
    }

    /// Kills every shell of the Session and forgets its tabs. Views hear it (`TerminalsChanged`), so
    /// a view that shows a tab of it (a canvas terminal after archive) learns the tab is gone.
    pub fn kill_all(&self, session_id: &str) {
        let removed = self.map.lock().remove(session_id);
        if let Some(s) = removed {
            for t in s.slots.into_iter().filter_map(|x| x.term) {
                let _ = t.killer.lock().kill();
            }
            self.notify(session_id);
        }
    }

    /// Live search (ADR 0037): lines of running shells' replay buffers that hold every needle,
    /// at most `cap` per Terminal. `(session id, terminal id, match)`.
    pub fn search(&self, needles: &[String], cap: usize) -> Vec<(SessionId, u32, crate::search::live::LiveMatch)> {
        let terms: Vec<(SessionId, u32, Arc<Terminal>)> = {
            let map = self.map.lock();
            map.iter().flat_map(|(sid, s)| s.slots.iter().filter_map(|x| Some((sid.clone(), x.id, x.term.clone()?)))).collect()
        };
        let mut out = Vec::new();
        for (sid, id, t) in terms {
            let bytes = t.out.lock().replay.clone();
            let lines = crate::search::live::terminal_lines(&bytes);
            out.extend(crate::search::live::scan(&lines, needles, cap).into_iter().map(|m| (sid.clone(), id, m)));
        }
        out
    }

    /// Kills every shell of every Session (Harness shutdown).
    pub fn kill_everything(&self) {
        let all: Vec<Session> = self.map.lock().drain().map(|(_, s)| s).collect();
        for t in all.into_iter().flat_map(|s| s.slots).filter_map(|x| x.term) {
            let _ = t.killer.lock().kill();
        }
    }

    fn get(&self, session_id: &str, terminal_id: u32) -> Option<Arc<Terminal>> {
        let map = self.map.lock();
        map.get(session_id)?.slots.iter().find(|x| x.id == terminal_id)?.term.clone()
    }

    fn spawn(&self, session_id: &str, terminal_id: u32, cmd: CommandBuilder, cols: u16, rows: u16, on_exit: Option<ExitHook>) -> anyhow::Result<Arc<Terminal>> {
        let pair = portable_pty::native_pty_system().openpty(size(cols, rows))?;
        let mut child = pair.slave.spawn_command(cmd)?;
        drop(pair.slave);
        let reader = pair.master.try_clone_reader()?;
        let mut writer = pair.master.take_writer()?;
        let (input_tx, input_rx) = std::sync::mpsc::channel::<Vec<u8>>();
        std::thread::Builder::new().name("terminal-input".into()).spawn(move || {
            for data in input_rx {
                if writer.write_all(&data).and_then(|()| writer.flush()).is_err() {
                    // The PTY is gone: its reader hits EOF, which ends the shell and sends `Exit`
                    // once. The queue closes with this thread, so later `input` calls fail.
                    break;
                }
            }
        })?;
        let term = Arc::new(Terminal {
            pid: child.process_id(),
            input: Mutex::new(input_tx),
            master: Mutex::new(pair.master),
            killer: Mutex::new(child.clone_killer()),
            out: Default::default(),
            unacked: Default::default(),
        });
        // Bounded, so a paused flush thread blocks the reader and the PTY fills up.
        let (tx, rx) = std::sync::mpsc::sync_channel(16);
        std::thread::spawn(move || read_loop(reader, tx));
        let (t, this, sid) = (term.clone(), self.clone(), session_id.to_owned());
        std::thread::spawn(move || {
            t.flush_loop(rx);
            let code = child.wait().ok().map(|s| s.exit_code());
            let ended = {
                let mut map = this.map.lock();
                let slot = map.get_mut(&sid).and_then(|s| s.slots.iter_mut().find(|x| x.id == terminal_id));
                match slot {
                    Some(x) if x.term.as_ref().is_some_and(|y| Arc::ptr_eq(y, &t)) => {
                        x.term = None;
                        true
                    }
                    _ => false,
                }
            };
            let mut out = t.out.lock();
            for (_, s) in out.sinks.drain(..) {
                s(TerminalOutput::Exit(code));
            }
            drop(out);
            if ended {
                this.notify(&sid);
            }
            if let Some(f) = on_exit {
                f(code, ended);
            }
        });
        Ok(term)
    }
}

/// Basename of `$SHELL` (the tab title before a shell runs).
fn default_shell_name() -> String {
    let sh = std::env::var("SHELL").unwrap_or_default();
    Path::new(&sh).file_name().map_or_else(|| "sh".into(), |n| n.to_string_lossy().into_owned())
}

/// Command name of a process (`ps`), without a login shell's leading `-`.
fn process_name(pid: i32) -> Option<String> {
    let out = std::process::Command::new("ps").args(["-o", "comm=", "-p", &pid.to_string()]).output().ok()?;
    let comm = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    let base = comm.rsplit('/').next().unwrap_or(&comm).trim_start_matches('-');
    (!base.is_empty()).then(|| base.to_owned())
}

/// The user's login shell, with the login-shell PATH and without host `CLAUDE*` vars.
fn shell(folder: &Path) -> CommandBuilder {
    with_env(CommandBuilder::new_default_prog(), folder)
}

/// `program args` in `folder`, with the same environment as the shell plus `env` (for `run`).
pub fn command(folder: &Path, program: &str, args: &[String], env: &std::collections::BTreeMap<String, String>) -> CommandBuilder {
    let mut cmd = CommandBuilder::new(program);
    cmd.args(args);
    let mut cmd = with_env(cmd, folder);
    for (k, v) in env {
        cmd.env(k, v);
    }
    cmd
}

fn with_env(mut cmd: CommandBuilder, folder: &Path) -> CommandBuilder {
    cmd.cwd(folder);
    for k in crate::agent_quirks::stripped_env() {
        cmd.env_remove(k);
    }
    cmd.env("PATH", crate::env::login_path());
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "Harness");
    // A GUI-launched app has no locale; shells then mangle UTF-8.
    if std::env::var_os("LANG").is_none() {
        cmd.env("LANG", "en_US.UTF-8");
    }
    cmd
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { rows: rows.max(1), cols: cols.max(1), pixel_width: 0, pixel_height: 0 }
}

fn read_loop(mut reader: Box<dyn Read + Send>, tx: SyncSender<Vec<u8>>) {
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        match reader.read(&mut buf) {
            Ok(0) | Err(_) => return,
            Ok(n) => {
                if tx.send(buf[..n].to_vec()).is_err() {
                    return;
                }
            }
        }
    }
}

#[derive(Default)]
struct Out {
    sinks: Vec<(u64, TerminalSink)>,
    replay: Vec<u8>,
}

struct Terminal {
    pid: Option<u32>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    /// Keystrokes for the PTY writer thread: a write to a full PTY blocks, never the caller.
    input: Mutex<std::sync::mpsc::Sender<Vec<u8>>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    out: Mutex<Out>,
    unacked: (Mutex<usize>, Condvar),
}

impl Terminal {
    /// Name of the foreground process and whether it is not the shell itself.
    fn foreground(&self) -> (String, bool) {
        let fg = self.master.lock().process_group_leader();
        let busy = matches!((fg, self.pid), (Some(f), Some(p)) if f > 0 && f as u32 != p);
        let name = fg.filter(|f| *f > 0).and_then(process_name).unwrap_or_else(default_shell_name);
        (name, busy)
    }

    fn attach(&self, sink: TerminalSink) -> u64 {
        // Unique across shells: a detach for a killed shell must not hit its successor.
        static NEXT_ID: AtomicU64 = AtomicU64::new(1);
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let mut out = self.out.lock();
        if sink(TerminalOutput::Replay(&out.replay)) {
            out.sinks.push((id, sink));
        }
        id
    }

    fn detach(&self, id: u64) {
        let mut out = self.out.lock();
        out.sinks.retain(|(i, _)| *i != id);
        if out.sinks.is_empty() {
            *self.unacked.0.lock() = 0;
            self.unacked.1.notify_all();
        }
    }

    fn resize(&self, cols: u16, rows: u16) -> anyhow::Result<()> {
        self.master.lock().resize(size(cols, rows))
    }

    fn flush_loop(&self, rx: Receiver<Vec<u8>>) {
        let mut last = Instant::now() - COALESCE;
        while let Ok(mut msg) = rx.recv() {
            // After a quiet spell (typing) output goes out at once; a stream sends at most every `COALESCE`.
            let deadline = last + COALESCE;
            while msg.len() < MAX_MESSAGE {
                let left = deadline.saturating_duration_since(Instant::now());
                let next = if left.is_zero() { rx.try_recv().ok() } else { rx.recv_timeout(left).ok() };
                let Some(c) = next else { break };
                msg.extend_from_slice(&c);
            }
            self.wait_for_acks();
            self.emit(&msg);
            last = Instant::now();
        }
    }

    fn wait_for_acks(&self) {
        let start = Instant::now();
        let mut n = self.unacked.0.lock();
        while *n > HIGH_WATER {
            let left = ACK_TIMEOUT.saturating_sub(start.elapsed());
            if left.is_zero() {
                *n = 0;
                return;
            }
            self.unacked.1.wait_for(&mut n, left);
        }
    }

    fn emit(&self, data: &[u8]) {
        let mut out = self.out.lock();
        out.replay.extend_from_slice(data);
        if out.replay.len() > REPLAY {
            let cut = out.replay.len() - REPLAY;
            out.replay.drain(..cut);
        }
        out.sinks.retain(|(_, s)| s(TerminalOutput::Data(data)));
        if !out.sinks.is_empty() {
            *self.unacked.0.lock() += data.len();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    /// Runs `cmd` as the Session's first Terminal.
    fn collect(terms: &Terminals, id: &str, cmd: CommandBuilder) -> mpsc::Receiver<Result<Vec<u8>, Option<u32>>> {
        terms.list(id);
        collect_in(terms, id, 1, cmd)
    }

    /// Runs `cmd` as an existing tab.
    fn collect_in(terms: &Terminals, id: &str, tid: u32, cmd: CommandBuilder) -> mpsc::Receiver<Result<Vec<u8>, Option<u32>>> {
        let t = terms.spawn(id, tid, cmd, 80, 24, None).unwrap();
        let mut map = terms.map.lock();
        map.get_mut(id).unwrap().slots.iter_mut().find(|x| x.id == tid).unwrap().term = Some(t.clone());
        drop(map);
        let (tx, rx) = mpsc::channel();
        let tx = Mutex::new(tx);
        t.attach(Box::new(move |o| {
            let msg = match o {
                TerminalOutput::Replay(d) | TerminalOutput::Data(d) => Ok(d.to_vec()),
                TerminalOutput::Exit(c) => Err(c),
            };
            tx.lock().send(msg).is_ok()
        }));
        rx
    }

    fn drain(rx: mpsc::Receiver<Result<Vec<u8>, Option<u32>>>) -> (String, Option<u32>) {
        let mut text = Vec::new();
        loop {
            match rx.recv_timeout(Duration::from_secs(10)).expect("terminal output") {
                Ok(d) => text.extend(d),
                Err(code) => return (String::from_utf8_lossy(&text).into_owned(), code),
            }
        }
    }

    #[test]
    fn runs_and_reports_exit() {
        let terms = Terminals::default();
        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.args(["-c", "echo hello-pty; exit 3"]);
        let (text, code) = drain(collect(&terms, "s1", cmd));
        assert!(text.contains("hello-pty"), "{text:?}");
        assert_eq!(code, Some(3));
        assert!(terms.get("s1", 1).is_none(), "an exited shell is forgotten");
        let tabs = terms.list("s1");
        assert!(tabs.len() == 1 && !tabs[0].running, "but its tab stays");
    }

    #[test]
    fn input_reaches_the_program() {
        let terms = Terminals::default();
        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.args(["-c", "read x; echo got-$x"]);
        let rx = collect(&terms, "s2", cmd);
        terms.input("s2", 1, b"abc\n").unwrap();
        let (text, code) = drain(rx);
        assert!(text.contains("got-abc"), "{text:?}");
        assert_eq!(code, Some(0));
    }

    #[test]
    fn many_inputs_reach_the_program_in_call_order() {
        let terms = Terminals::default();
        // `cat` with echo off: what it prints is what was written, in order.
        let rx = collect(&terms, "ord", sh("stty -echo; echo ready-go; cat"));
        let mut ready = String::new();
        while !ready.contains("ready-go") {
            ready.push_str(&String::from_utf8_lossy(&rx.recv_timeout(Duration::from_secs(10)).unwrap().unwrap()));
        }
        let expected: String = (0..500).map(|i| format!("k{i};\n")).collect();
        for i in 0..500 {
            terms.input("ord", 1, format!("k{i};\n").as_bytes()).unwrap();
        }
        let mut seen = String::new();
        while !seen.contains("k499;") {
            seen.push_str(&String::from_utf8_lossy(&rx.recv_timeout(Duration::from_secs(10)).unwrap().unwrap()));
        }
        let got = seen.replace('\r', "");
        assert!(got.trim() == expected.trim(), "input arrived out of order or damaged");
        terms.kill_all("ord");
    }

    #[test]
    fn a_later_view_gets_earlier_output_as_replay_first() {
        let terms = Terminals::default();
        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.args(["-c", "echo before-attach; read x"]);
        let first = collect(&terms, "s4", cmd);
        // The first view gets an empty replay, then the output.
        let mut seen = Vec::new();
        while !String::from_utf8_lossy(&seen).contains("before-attach") {
            seen.extend(first.recv_timeout(Duration::from_secs(10)).unwrap().unwrap());
        }
        let (tx, rx) = mpsc::channel();
        let tx = Mutex::new(tx);
        terms.get("s4", 1).unwrap().attach(Box::new(move |o| {
            let tag = match o {
                TerminalOutput::Replay(d) => format!("replay:{}", String::from_utf8_lossy(d)),
                TerminalOutput::Data(d) => format!("data:{}", String::from_utf8_lossy(d)),
                TerminalOutput::Exit(_) => "exit".into(),
            };
            tx.lock().send(tag).is_ok()
        }));
        let msg = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(msg.starts_with("replay:") && msg.contains("before-attach"), "{msg:?}");
        terms.kill("s4", 1);
    }

    fn sh(script: &str) -> CommandBuilder {
        let mut c = CommandBuilder::new("/bin/sh");
        c.args(["-c", script]);
        c
    }

    #[test]
    fn terminals_are_independent_and_closable() {
        let terms = Terminals::default();
        let a = collect(&terms, "m", sh("read x; echo A-$x"));
        let second = terms.open("m");
        assert_eq!(second, 2);
        let b = collect_in(&terms, "m", second, sh("read x; echo B-$x"));
        let tabs = terms.list("m");
        assert_eq!(tabs.iter().map(|t| t.id).collect::<Vec<_>>(), [1, 2]);
        assert!(tabs.iter().all(|t| t.running));
        terms.input("m", 2, b"two\n").unwrap();
        let (text, _) = drain(b);
        assert!(text.contains("B-two") && !text.contains("A-"), "{text:?}");
        terms.input("m", 1, b"one\n").unwrap();
        let (text, _) = drain(a);
        assert!(text.contains("A-one") && !text.contains("B-"), "{text:?}");
        // Closing removes the tab; ids are not reused.
        terms.close("m", 1);
        assert_eq!(terms.list("m").iter().map(|t| t.id).collect::<Vec<_>>(), [2]);
        assert_eq!(terms.open("m"), 3);
        assert!(terms.input("m", 1, b"x").is_err());
        terms.kill_all("m");
        assert_eq!(terms.list("m").len(), 1, "a fresh first tab after kill_all");
    }

    #[test]
    fn kill_all_tells_views_the_tabs_are_gone() {
        let heard = Arc::new(Mutex::new(Vec::<String>::new()));
        let h = heard.clone();
        let terms = Terminals::new(move |s| h.lock().push(s.to_owned()));
        // A Session without tabs: nothing to forget, nothing to tell.
        terms.kill_all("none");
        assert!(heard.lock().is_empty());
        terms.open("k");
        heard.lock().clear();
        terms.kill_all("k");
        assert_eq!(*heard.lock(), ["k"]);
    }

    fn alive(pid: &str) -> bool {
        std::process::Command::new("kill").args(["-0", pid]).stderr(std::process::Stdio::null()).status().is_ok_and(|s| s.success())
    }

    /// Types `line` (which must start a background job and print `bgpid=$!`) into an interactive
    /// shell, closes the tab, and returns whether `Exit` reached the view within 5 s and whether
    /// the job is still alive afterwards. The job is killed before returning.
    fn close_with_background_job(line: &str) -> (bool, bool) {
        let terms = Terminals::default();
        // An interactive shell has job control, like the user's: its background job is a process
        // group of its own.
        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.arg("-i");
        let rx = collect(&terms, "bg", cmd);
        terms.input("bg", 1, format!("{line}\n").as_bytes()).unwrap();
        let mut seen = String::new();
        let pid = loop {
            let d = rx.recv_timeout(Duration::from_secs(10)).expect("the shell's output").expect("the shell is still running");
            seen.push_str(&String::from_utf8_lossy(&d));
            // The typed line is echoed with `$!` unexpanded: take the first `bgpid=` followed by digits.
            let found = seen.split("bgpid=").skip(1).map(|r| r.chars().take_while(char::is_ascii_digit).collect::<String>()).find(|p| !p.is_empty());
            if let Some(pid) = found {
                break pid;
            }
        };
        assert!(alive(&pid), "the background job runs");

        terms.close("bg", 1);
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut exited = false;
        while let Some(left) = deadline.checked_duration_since(Instant::now()) {
            match rx.recv_timeout(left) {
                Ok(Ok(_)) => {}
                Ok(Err(_)) => {
                    exited = true;
                    break;
                }
                Err(_) => break,
            }
        }
        let job_alive = alive(&pid);
        // Do not leave the job behind, whatever the outcome.
        let _ = std::process::Command::new("kill").args(["-9", &pid]).status();
        (exited, job_alive)
    }

    /// macOS revokes the terminal when its session leader dies, which ends the PTY's output and
    /// hangs up the job. Linux does not: the job keeps the PTY open, so `Exit` is never sent (the
    /// same leak as below, with a plain job). A real product bug, pinned here as ignored off macOS.
    #[test]
    #[cfg_attr(not(target_os = "macos"), ignore = "known: on Linux a background job keeps the PTY open after close")]
    fn closing_a_tab_with_a_background_job_sends_exit_and_ends_the_job() {
        let (exited, job_alive) = close_with_background_job("sleep 300 & echo bgpid=$!");
        assert!(exited, "Exit was not sent within 5 s of closing the tab");
        assert!(!job_alive, "the background job survived the close");
    }

    /// Closing only kills the shell: a job that ignores the hangup (`nohup`) outlives the tab
    /// (`Exit` is sent, the process stays).
    #[test]
    #[ignore = "known: a job that ignores the hangup outlives the closed tab"]
    fn closing_a_tab_with_a_hangup_ignoring_job_sends_exit_and_ends_the_job() {
        let (exited, job_alive) = close_with_background_job("nohup sleep 300 >/dev/null 2>&1 & echo bgpid=$!");
        assert!(exited, "Exit was not sent within 5 s of closing the tab");
        assert!(!job_alive, "the background job survived the close");
    }

    /// Runs `script` with `Terminals::run`; the receiver gets what `on_exit` was called with.
    fn run_hooked(terms: &Terminals, id: &str, script: &str) -> (u32, mpsc::Receiver<(Option<u32>, bool)>) {
        let (tx, rx) = mpsc::channel();
        let tid = terms.run(id, "Sign in", sh(script), Box::new(move |code, natural| tx.send((code, natural)).unwrap())).unwrap();
        (tid, rx)
    }

    #[test]
    fn run_starts_the_command_at_once_and_reports_its_exit() {
        let terms = Terminals::default();
        let (tid, rx) = run_hooked(&terms, "r", "echo signing-in; read x; exit 4");
        // Output from before a view attached reaches it (replay, then live).
        let (tx, out) = mpsc::channel();
        let tx = Mutex::new(tx);
        terms
            .attach(
                "r",
                tid,
                Path::new("/"),
                80,
                24,
                Box::new(move |o| {
                    if let TerminalOutput::Replay(d) | TerminalOutput::Data(d) = o {
                        let _ = tx.lock().send(String::from_utf8_lossy(d).into_owned());
                    }
                    true
                }),
            )
            .unwrap();
        let mut seen = String::new();
        while !seen.contains("signing-in") {
            seen.push_str(&out.recv_timeout(Duration::from_secs(10)).unwrap());
        }
        terms.input("r", tid, b"\n").unwrap();
        assert_eq!(rx.recv_timeout(Duration::from_secs(10)).unwrap(), (Some(4), true));
        let tab = terms.list("r").into_iter().find(|t| t.id == tid).unwrap();
        assert!(tab.title == "Sign in" && !tab.running, "{tab:?}");
        // The tab stays; attaching again starts a shell, which drops the label.
        terms.attach("r", tid, Path::new("/"), 80, 24, Box::new(|_| true)).unwrap();
        assert_ne!(terms.list("r").into_iter().find(|t| t.id == tid).unwrap().title, "Sign in");
        terms.kill_all("r");
    }

    #[test]
    fn closing_a_run_tab_reports_it_as_not_ended_on_its_own() {
        let terms = Terminals::default();
        let (tid, rx) = run_hooked(&terms, "c", "read x");
        assert!(terms.list("c").into_iter().any(|t| t.id == tid && t.running && t.title == "Sign in"));
        terms.close("c", tid);
        let (_, natural) = rx.recv_timeout(Duration::from_secs(10)).unwrap();
        assert!(!natural);
    }

    #[test]
    fn large_output_arrives_whole_and_coalesced() {
        let terms = Terminals::default();
        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.args(["-c", "i=0; while [ $i -lt 20000 ]; do echo line-$i; i=$((i+1)); done"]);
        let rx = collect(&terms, "s3", cmd);
        let mut msgs = 0;
        let mut text = Vec::new();
        while let Ok(Ok(d)) = rx.recv_timeout(Duration::from_secs(10)) {
            msgs += 1;
            text.extend(d);
            terms.ack("s3", 1, text.len());
        }
        let text = String::from_utf8_lossy(&text);
        assert!(text.contains("line-19999"));
        assert!(msgs < 2000, "{msgs} messages for {} bytes", text.len());
    }
}
