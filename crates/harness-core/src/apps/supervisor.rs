//! `harness app-run --parent <pid> -- <program> [args...]`: runs an App's command and ends its
//! process group when the Harness dies, even by SIGKILL (ADR 0035).
//!
//! It leads its own process group; the App runs in it too. SIGTERM to the group (the Harness
//! stopping the App) reaches the App; this process blocks it, waits for the App and exits with
//! its code. Every 200 ms it checks its parent: once the Harness is gone (it was re-parented),
//! it sends SIGTERM to the group, waits up to 3 s, then SIGKILL (which also ends this process).

use std::time::{Duration, Instant};

use nix::sys::signal::{SigSet, Signal, kill, killpg};
use nix::unistd::{Pid, getpgrp, getpid, getppid, setpgid};

const POLL: Duration = Duration::from_millis(200);
const GRACE: Duration = Duration::from_secs(3);

/// Runs the supervisor with the arguments after `app-run`; never returns.
pub fn run(args: impl IntoIterator<Item = String>) -> ! {
    let code = match supervise(args.into_iter().collect()) {
        Ok(code) => code,
        Err(e) => {
            eprintln!("app-run: {e:#}");
            127
        }
    };
    std::process::exit(code)
}

fn supervise(args: Vec<String>) -> anyhow::Result<i32> {
    let mut parent = None;
    let mut it = args.into_iter();
    let mut command = Vec::new();
    while let Some(a) = it.next() {
        match a.as_str() {
            "--parent" => parent = it.next().and_then(|p| p.parse::<i32>().ok()),
            "--" => {
                command = it.by_ref().collect();
                break;
            }
            other => anyhow::bail!("unknown argument {other}"),
        }
    }
    let parent = Pid::from_raw(parent.ok_or_else(|| anyhow::anyhow!("--parent <pid> is required"))?);
    let (program, rest) = command.split_first().ok_or_else(|| anyhow::anyhow!("no command after --"))?;
    let me = getpid();
    // Lead a group of our own (a no-op when the Harness already made one), so the group we end is never the caller's.
    let _ = setpgid(Pid::from_raw(0), Pid::from_raw(0));
    let leader = getpgrp() == me;
    let mut child = std::process::Command::new(program).args(rest).spawn()?;
    // Blocked after the spawn (a child inherits the mask) and before the watcher thread starts
    // (which inherits it too), so no thread of this process takes it.
    let mut term = SigSet::empty();
    term.add(Signal::SIGTERM);
    term.thread_block()?;
    let child_pid = Pid::from_raw(i32::try_from(child.id())?);
    let orphaned = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let flag = orphaned.clone();
    std::thread::spawn(move || {
        while getppid() == parent {
            std::thread::sleep(POLL);
        }
        flag.store(true, std::sync::atomic::Ordering::SeqCst);
        let signal = |s: Signal| {
            let _ = if leader { killpg(me, s) } else { kill(child_pid, s) };
        };
        signal(Signal::SIGTERM);
        let start = Instant::now();
        // Others of the group still run: the App, or what it started.
        while start.elapsed() < GRACE && others_in_group(me) {
            std::thread::sleep(Duration::from_millis(50));
        }
        signal(Signal::SIGKILL);
        std::process::exit(137);
    });
    let status = child.wait()?;
    if orphaned.load(std::sync::atomic::Ordering::SeqCst) {
        // The watcher ends the group, and this process with it.
        loop {
            std::thread::park();
        }
    }
    use std::os::unix::process::ExitStatusExt;
    Ok(status.code().unwrap_or_else(|| 128 + status.signal().unwrap_or(0)))
}

/// Whether a process other than `me` is in the group `me` leads (`ps`; false when it fails).
fn others_in_group(me: Pid) -> bool {
    let Ok(out) = std::process::Command::new("ps").args(["-A", "-o", "pid=,pgid=,stat="]).output() else { return false };
    String::from_utf8_lossy(&out.stdout).lines().any(|l| {
        let f: Vec<&str> = l.split_whitespace().collect();
        f.len() >= 3 && f[1] == me.to_string() && f[0] != me.to_string() && !f[2].starts_with('Z')
    })
}
