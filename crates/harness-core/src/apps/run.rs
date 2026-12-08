//! Starting, watching and stopping an App's process, and the pid files `sweep` reads.

use std::path::Path;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use nix::sys::signal::{Signal, killpg};
use nix::unistd::Pid;
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::task::AbortHandle;

use super::{App, Config, proxy};
use crate::api::{AppDef, AppLogSource, AppState};

/// After SIGTERM, how long the App's group gets before SIGKILL.
pub(super) const GRACE: Duration = Duration::from_secs(3);
/// How often the ready check connects.
const PROBE: Duration = Duration::from_millis(250);

/// The live part of an App.
pub(super) struct St {
    pub(super) state: AppState,
    pub(super) app_port: Option<u16>,
    pub(super) proxy_port: Option<u16>,
    /// The process group (the pid of the supervisor or `sh`), while it runs.
    pgid: Option<i32>,
    /// Bumped on each start and stop; background tasks of an older run change nothing.
    run: u64,
    pub(super) proxy: Option<AbortHandle>,
    probe: Option<AbortHandle>,
    /// Turns true once the process was reaped.
    exited: Option<tokio::sync::watch::Receiver<bool>>,
}

impl Default for St {
    fn default() -> Self {
        Self { state: AppState::Stopped, app_port: None, proxy_port: None, pgid: None, run: 0, proxy: None, probe: None, exited: None }
    }
}

/// A free port on loopback (bound and released); `want` when it is free.
fn free_port(want: Option<u16>) -> anyhow::Result<u16> {
    if let Some(p) = want
        && std::net::TcpListener::bind(("127.0.0.1", p)).is_ok()
    {
        return Ok(p);
    }
    Ok(std::net::TcpListener::bind(("127.0.0.1", 0))?.local_addr()?.port())
}

/// Starts the proxy unless it runs, on the port it had before when that is free.
async fn start_proxy(app: &Arc<App>) -> anyhow::Result<()> {
    let want = {
        let st = app.st.lock();
        if st.proxy.is_some() {
            return Ok(());
        }
        st.proxy_port
    };
    let listener = match want {
        Some(p) => match tokio::net::TcpListener::bind(("127.0.0.1", p)).await {
            Ok(l) => l,
            Err(_) => tokio::net::TcpListener::bind(("127.0.0.1", 0)).await?,
        },
        None => tokio::net::TcpListener::bind(("127.0.0.1", 0)).await?,
    };
    let port = listener.local_addr()?.port();
    let task = tokio::spawn(proxy::serve(listener, app.clone()));
    let mut st = app.st.lock();
    st.proxy_port = Some(port);
    st.proxy = Some(task.abort_handle());
    Ok(())
}

pub(super) async fn start(config: &Config, app: &Arc<App>, def: &AppDef, folder: &Path) -> anyhow::Result<()> {
    // A run that failed to listen may still have its process.
    let stale = {
        let st = app.st.lock();
        !matches!(st.state, AppState::Starting | AppState::Running) && st.pgid.is_some()
    };
    if stale {
        stop(config, app, GRACE).await;
    }
    let run = {
        let mut st = app.st.lock();
        if matches!(st.state, AppState::Starting | AppState::Running) {
            return Ok(());
        }
        st.state = AppState::Starting;
        st.run += 1;
        st.run
    };
    app.changed();
    match spawn(config, app, def, folder, run).await {
        Ok(()) => Ok(()),
        Err(e) => {
            let reason = format!("{e:#}");
            app.log(AppLogSource::Harness, &format!("could not start: {reason}"));
            set_state(app, run, AppState::Failed { reason: reason.clone() });
            Err(anyhow::anyhow!(reason))
        }
    }
}

/// Sets the state when the run is still the current one.
fn set_state(app: &App, run: u64, state: AppState) -> bool {
    {
        let mut st = app.st.lock();
        if st.run != run {
            return false;
        }
        st.state = state;
    }
    app.changed();
    true
}

/// Whether `run` is still the current run (no stop or newer start came in between).
fn current(app: &App, run: u64) -> bool {
    app.st.lock().run == run
}

async fn spawn(config: &Config, app: &Arc<App>, def: &AppDef, folder: &Path, run: u64) -> anyhow::Result<()> {
    start_proxy(app).await?;
    if !current(app, run) {
        // Stopped while the proxy started: the stop did not see this proxy.
        let mut st = app.st.lock();
        if st.state == AppState::Stopped
            && let Some(p) = st.proxy.take()
        {
            p.abort();
        }
        return Ok(());
    }
    let Some(command) = def.command.clone() else {
        // Port-only: a server the Harness does not run. Starting it checks the port.
        let port = def.port.ok_or_else(|| anyhow::anyhow!("the app has no command and no port"))?;
        app.st.lock().app_port = Some(port);
        match proxy::connect(port).await {
            Ok(_) => {
                app.log(AppLogSource::Harness, &format!("port {port} answers"));
                set_state(app, run, AppState::Running);
            }
            Err(_) => {
                app.log(AppLogSource::Harness, &format!("nothing listens on port {port}"));
                set_state(app, run, AppState::Failed { reason: format!("nothing listens on port {port}") });
            }
        }
        return Ok(());
    };
    let port = match def.port {
        // Another server on the port would answer the ready check in the App's place.
        Some(p) if proxy::connect(p).await.is_ok() => anyhow::bail!("port {p} is already in use"),
        Some(p) => p,
        None => free_port(app.st.lock().app_port)?,
    };
    let mut args: Vec<String> = Vec::new();
    let program = match &config.runner {
        Some((runner, runner_args)) => {
            args.extend(runner_args.iter().cloned());
            args.extend(["--parent".to_owned(), std::process::id().to_string(), "--".to_owned(), "sh".to_owned()]);
            runner.clone()
        }
        None => "sh".to_owned(),
    };
    args.extend(["-c".to_owned(), command.clone()]);
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(&args).current_dir(folder).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).process_group(0);
    // The Terminal's environment (`terminal.rs`), plus where to listen.
    for k in crate::agent_quirks::stripped_env() {
        cmd.env_remove(k);
    }
    cmd.env("PATH", crate::env::login_path());
    if std::env::var_os("LANG").is_none() {
        cmd.env("LANG", "en_US.UTF-8");
    }
    cmd.env("PORT", port.to_string()).env("HOST", "127.0.0.1").env("BROWSER", "none");
    cmd.envs(&def.env);
    let mut child = cmd.spawn()?;
    let pgid = i32::try_from(child.id().ok_or_else(|| anyhow::anyhow!("the process ended at once"))?)?;
    let (tx, rx) = tokio::sync::watch::channel(false);
    let superseded = {
        let mut st = app.st.lock();
        if st.run == run {
            st.pgid = Some(pgid);
            st.app_port = Some(port);
            st.exited = Some(rx);
        }
        st.run != run
    };
    if superseded {
        // A stop came in after the run began: nobody else knows this process.
        tokio::spawn(async move {
            stop_group(pgid, GRACE).await;
            let _ = child.wait().await;
        });
        return Ok(());
    }
    app.log(AppLogSource::Harness, &format!("$ {command}   (PORT={port}, in {})", folder.display()));
    write_pid_file(config, app, pgid, &command).await;
    if !current(app, run) {
        // `stop` may have removed the file before it was written: remove it when it is still ours.
        let path = pid_file(config, app);
        let ours = std::fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok()).is_some_and(|f| f["pgid"] == pgid);
        if ours {
            let _ = std::fs::remove_file(path);
        }
    }
    if let Some(out) = child.stdout.take() {
        tokio::spawn(read_lines(app.clone(), out, AppLogSource::Stdout));
    }
    if let Some(err) = child.stderr.take() {
        tokio::spawn(read_lines(app.clone(), err, AppLogSource::Stderr));
    }
    let watcher = app.clone();
    let pid_file = pid_file(config, app);
    tokio::spawn(async move {
        let status = child.wait().await;
        let _ = tx.send(true);
        let current = {
            let mut st = watcher.st.lock();
            let current = st.run == run;
            if current {
                st.pgid = None;
            }
            current
        };
        if !current {
            return;
        }
        // What it started and left behind goes with it (SIGTERM, then SIGKILL after the grace).
        tokio::spawn(stop_group(pgid, GRACE));
        let _ = std::fs::remove_file(pid_file);
        let code = status.ok().and_then(|s| s.code());
        watcher.log(AppLogSource::Harness, &format!("exited{}", code.map(|c| format!(" with code {c}")).unwrap_or_default()));
        set_state(&watcher, run, AppState::Exited { code });
    });
    let probe = tokio::spawn(ready(app.clone(), run, pgid, config.ready_timeout));
    app.st.lock().probe = Some(probe.abort_handle());
    Ok(())
}

/// The most of one line `read_lines` keeps; the rest, up to the newline, is dropped.
const MAX_READ_LINE: usize = 16 * 1024;

/// Logs each line of `r`, keeping at most `MAX_READ_LINE` bytes of a line in memory.
async fn read_lines(app: Arc<App>, r: impl AsyncRead + Unpin, source: AppLogSource) {
    read_capped_lines(r, |line| app.log(source, line)).await;
}

async fn read_capped_lines(r: impl AsyncRead + Unpin, mut emit: impl FnMut(&str)) {
    let mut r = BufReader::new(r);
    let mut line = Vec::new();
    let mut cut = false;
    let mut flush = |line: &mut Vec<u8>, cut: &mut bool| {
        let mut text = String::from_utf8_lossy(line).into_owned();
        if std::mem::take(cut) {
            text.push_str(" [cut]");
        }
        emit(&text);
        line.clear();
    };
    loop {
        let Ok(buf) = r.fill_buf().await else { return };
        if buf.is_empty() {
            if !line.is_empty() || cut {
                flush(&mut line, &mut cut);
            }
            return;
        }
        let (part, ended) = match buf.iter().position(|b| *b == b'\n') {
            Some(i) => (&buf[..i], true),
            None => (buf, false),
        };
        let room = MAX_READ_LINE.saturating_sub(line.len());
        line.extend_from_slice(&part[..part.len().min(room)]);
        cut |= part.len() > room;
        let used = part.len() + usize::from(ended);
        r.consume(used);
        if ended {
            flush(&mut line, &mut cut);
        }
    }
}

/// Connects to the App's port until it answers: `Running`. A process that listens elsewhere
/// (it ignored `$PORT`) is found with `lsof`, and its port taken. After `timeout`: `Failed`.
async fn ready(app: Arc<App>, run: u64, pgid: i32, timeout: Duration) {
    let start = tokio::time::Instant::now();
    let mut tries = 0u32;
    loop {
        let port = {
            let st = app.st.lock();
            if st.run != run || st.state != AppState::Starting {
                return;
            }
            st.app_port
        };
        let Some(port) = port else { return };
        if proxy::connect(port).await.is_ok() {
            app.log(AppLogSource::Harness, &format!("listening on port {port}"));
            set_state(&app, run, AppState::Running);
            return;
        }
        if start.elapsed() >= timeout {
            app.log(AppLogSource::Harness, &format!("nothing listens on port {port} after {}s", timeout.as_secs()));
            set_state(&app, run, AppState::Failed { reason: format!("nothing listens on port {port}") });
            return;
        }
        tries += 1;
        if tries.is_multiple_of(4)
            && let Some(found) = listening_port(pgid).await.filter(|p| *p != port)
        {
            let mut st = app.st.lock();
            if st.run != run {
                return;
            }
            st.app_port = Some(found);
            drop(st);
            app.log(AppLogSource::Harness, &format!("it listens on port {found}, not on $PORT ({port})"));
            continue;
        }
        tokio::time::sleep(PROBE).await;
    }
}

/// A TCP port a process of the group listens on (`lsof`).
async fn listening_port(pgid: i32) -> Option<u16> {
    let opts = crate::proc::Opts::new(Duration::from_secs(5)).args(["-a", "-g", &pgid.to_string(), "-iTCP", "-sTCP:LISTEN", "-Fn", "-P", "-n"]);
    let out = crate::proc::run("lsof", opts).await.ok()?;
    out.stdout_lossy().lines().filter_map(|l| l.strip_prefix('n')).find_map(|addr| addr.rsplit(':').next()?.parse().ok())
}

/// Stops the run: proxy and checks end, then the group gets SIGTERM and, after `grace`, SIGKILL.
pub(super) async fn stop(config: &Config, app: &Arc<App>, grace: Duration) {
    let (was, pgid, exited, proxy, probe) = {
        let mut st = app.st.lock();
        st.run += 1;
        let was = std::mem::replace(&mut st.state, AppState::Stopped);
        (was, st.pgid.take(), st.exited.take(), st.proxy.take(), st.probe.take())
    };
    proxy.into_iter().chain(probe).for_each(|h| h.abort());
    if let Some(pgid) = pgid {
        stop_group(pgid, grace).await;
        if let Some(mut exited) = exited {
            let _ = tokio::time::timeout(Duration::from_secs(1), exited.wait_for(|e| *e)).await;
        }
        let _ = std::fs::remove_file(pid_file(config, app));
        app.log(AppLogSource::Harness, "stopped");
    }
    if was != AppState::Stopped {
        app.changed();
    }
}

/// SIGTERM to the group, SIGKILL when it is not empty after `grace`.
async fn stop_group(pgid: i32, grace: Duration) {
    let pgid = Pid::from_raw(pgid);
    if killpg(pgid, Signal::SIGTERM).is_err() {
        return;
    }
    let deadline = tokio::time::Instant::now() + grace;
    while tokio::time::Instant::now() < deadline {
        if killpg(pgid, None).is_err() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let _ = killpg(pgid, Signal::SIGKILL);
}

fn pid_file(config: &Config, app: &App) -> std::path::PathBuf {
    config.run_dir.join(format!("{}-{}.json", app.session_id, app.id))
}

/// `ps` line of a process: its start time and command, which identify it across pid reuse.
async fn ps_line(pid: i32) -> Option<String> {
    let opts = crate::proc::Opts::new(Duration::from_secs(5)).args(["-o", "lstart=,command=", "-p", &pid.to_string()]);
    let line = crate::proc::run("ps", opts).await.ok()?.stdout_lossy().trim().to_owned();
    (!line.is_empty()).then_some(line)
}

async fn write_pid_file(config: &Config, app: &App, pgid: i32, command: &str) {
    let Some(ps) = ps_line(pgid).await else { return };
    let body = serde_json::json!({ "pgid": pgid, "ps": ps, "command": command });
    if let Err(e) = std::fs::create_dir_all(&config.run_dir).and_then(|()| std::fs::write(pid_file(config, app), body.to_string())) {
        tracing::warn!("writing the pid file of app {}: {e}", app.id);
    }
}

/// The groups (pgid, `ps` line) of the pid files a crashed Harness left. Reads and removes the
/// files at once, before any App of this run starts, so a new App's file is never taken for one.
pub(super) fn left_over(run_dir: &Path) -> Vec<(i32, String)> {
    let Ok(entries) = std::fs::read_dir(run_dir) else { return vec![] };
    let files: Vec<std::path::PathBuf> = entries.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|e| e == "json")).collect();
    files
        .into_iter()
        .filter_map(|path| {
            let file = std::fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok());
            let _ = std::fs::remove_file(&path);
            let f = file?;
            Some((i32::try_from(f["pgid"].as_i64()?).ok()?, f["ps"].as_str()?.to_owned()))
        })
        .collect()
}

/// Ends the App groups `left_over` found when `ps` shows the same process (start time and command).
pub(super) async fn sweep(groups: Vec<(i32, String)>) {
    for (pgid, ps) in groups {
        if pgid > 1 && ps_line(pgid).await.is_some_and(|now| now == ps) {
            tracing::info!("ending app process group {pgid} left by an earlier run");
            let _ = killpg(Pid::from_raw(pgid), Signal::SIGKILL);
        }
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, reason = "tests fail loudly")]
    use super::*;

    #[tokio::test]
    async fn sweep_ends_only_the_process_the_file_names() {
        let dir = tempfile::tempdir().unwrap();
        let spawn = || tokio::process::Command::new("sleep").arg("60").process_group(0).kill_on_drop(true).spawn().unwrap();
        let (mut left, mut other) = (spawn(), spawn());
        let (a, b) = (left.id().unwrap() as i32, other.id().unwrap() as i32);
        let ps = ps_line(a).await.unwrap();
        std::fs::write(dir.path().join("s-a.json"), serde_json::json!({ "pgid": a, "ps": ps }).to_string()).unwrap();
        // Same pid, another process: the start time or command differ.
        std::fs::write(dir.path().join("s-b.json"), serde_json::json!({ "pgid": b, "ps": "Mon Jan  1 00:00:00 2024 sleep 60" }).to_string()).unwrap();
        sweep(left_over(dir.path())).await;
        assert!(tokio::time::timeout(Duration::from_secs(5), left.wait()).await.is_ok(), "the left-over group ends");
        assert!(other.try_wait().unwrap().is_none(), "another process is not touched");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn sweep_leaves_an_app_started_after_launch() {
        let dir = tempfile::tempdir().unwrap();
        // The earlier run's file names a process that is gone.
        std::fs::write(dir.path().join("s-a.json"), serde_json::json!({ "pgid": 999_999, "ps": "Mon Jan  1 00:00:00 2024 sleep 60" }).to_string()).unwrap();
        let found = left_over(dir.path());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0, "read and removed at launch");
        // The same App starts again before the sweep runs, and writes its file under the same name.
        let mut new = tokio::process::Command::new("sleep").arg("60").process_group(0).kill_on_drop(true).spawn().unwrap();
        let pgid = new.id().unwrap() as i32;
        std::fs::write(dir.path().join("s-a.json"), serde_json::json!({ "pgid": pgid, "ps": ps_line(pgid).await.unwrap() }).to_string()).unwrap();
        sweep(found).await;
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(new.try_wait().unwrap().is_none(), "the new App runs on");
        assert!(dir.path().join("s-a.json").exists(), "its pid file stays");
    }

    #[tokio::test]
    async fn a_long_line_is_cut_without_holding_it_all() {
        let mut input = "x".repeat(100 * 1024).into_bytes();
        input.extend_from_slice(b"\nok\n\ntail");
        let mut lines = Vec::new();
        read_capped_lines(&input[..], |l| lines.push(l.to_owned())).await;
        assert_eq!(lines.len(), 4, "{:?}", lines.iter().map(String::len).collect::<Vec<_>>());
        assert_eq!(lines[0], format!("{} [cut]", "x".repeat(MAX_READ_LINE)));
        assert_eq!(lines[1..], ["ok", "", "tail"]);
    }
}
