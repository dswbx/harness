//! Opt-in self-update from GitHub Releases (`latest.json`, stable only). Release builds check at
//! launch and every hour; a newer release only shows as available. The user starts the
//! download (`update_install`), then restarts when they like. The app shell follows
//! `update-state`. Dev builds never update.

use parking_lot::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

const EVERY: Duration = Duration::from_secs(60 * 60);

#[derive(Clone, Serialize, Default, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum UpdateState {
    #[default]
    Idle,
    Available {
        version: String,
    },
    Downloading {
        version: String,
        percent: Option<u8>,
    },
    Ready {
        version: String,
    },
    Failed {
        version: String,
        error: String,
    },
}

#[derive(Default)]
pub struct Updates {
    /// One check or install at a time.
    busy: tokio::sync::Mutex<()>,
    state: Mutex<(UpdateState, Option<Update>)>,
}

fn set(app: &AppHandle, state: UpdateState, update: Option<Update>) {
    let updates = app.state::<Updates>();
    let mut s = updates.state.lock();
    if update.is_some() {
        s.1 = update;
    }
    s.0 = state.clone();
    let _ = app.emit("update-state", state);
}

fn current(app: &AppHandle) -> UpdateState {
    app.state::<Updates>().state.lock().0.clone()
}

/// Looks for a newer release; marks it available without downloading. Leaves a download in
/// progress or an installed update alone.
async fn check(app: &AppHandle) -> Result<UpdateState, String> {
    if cfg!(debug_assertions) {
        return Err("Updates only work in release builds".into());
    }
    let updates = app.state::<Updates>();
    let _busy = updates.busy.lock().await;
    if matches!(current(app), UpdateState::Downloading { .. } | UpdateState::Ready { .. }) {
        return Ok(current(app));
    }
    let found = app.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())?;
    match found {
        Some(update) => set(app, UpdateState::Available { version: update.version.clone() }, Some(update)),
        None => set(app, UpdateState::Idle, None),
    }
    Ok(current(app))
}

pub fn spawn_checks(app: &AppHandle) {
    if cfg!(debug_assertions) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            if let Err(e) = check(&app).await {
                tracing::warn!("update check failed: {e}");
            }
            tokio::time::sleep(EVERY).await;
        }
    });
}

#[tauri::command]
pub fn update_state(app: AppHandle) -> UpdateState {
    current(&app)
}

#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<UpdateState, String> {
    check(&app).await
}

/// Downloads and installs the available update; it applies on the next restart.
#[tauri::command]
pub async fn update_install(app: AppHandle) -> Result<(), String> {
    let updates = app.state::<Updates>();
    let _busy = updates.busy.lock().await;
    let Some(update) = updates.state.lock().1.clone() else {
        return Err("No update available".into());
    };
    let version = update.version.clone();
    set(&app, UpdateState::Downloading { version: version.clone(), percent: None }, None);
    let (mut done, mut last) = (0u64, None);
    let result = update
        .download_and_install(
            |chunk, total| {
                done += chunk as u64;
                let percent = total.filter(|t| *t > 0).map(|t| (done * 100 / t).min(100) as u8);
                if percent != last {
                    last = percent;
                    set(&app, UpdateState::Downloading { version: version.clone(), percent }, None);
                }
            },
            || {},
        )
        .await;
    match result {
        Ok(()) => {
            tracing::info!(%version, "update installed, waiting for restart");
            set(&app, UpdateState::Ready { version }, None);
            Ok(())
        }
        Err(e) => {
            set(&app, UpdateState::Failed { version, error: e.to_string() }, None);
            Err(e.to_string())
        }
    }
}

/// `request_restart`, not `restart`: from a command (main thread) `restart` exits at once and skips
/// `RunEvent::Exit`, where the window-state plugin saves the window size and position.
///
/// macOS: Tauri's restart runs `open -n Harness.app` while this process still runs. Two
/// instances run for a moment, so the Dock gives the new one its own tile, apart from the pinned
/// one, and keeps it there. Instead a detached helper waits for this process to end, then opens
/// the bundle. One instance at a time, so the new one shows in the pinned tile.
#[tauri::command]
pub fn update_restart(app: AppHandle) {
    #[cfg(target_os = "macos")]
    if let Some(bundle) = tauri::process::current_binary(&app.env()).ok().as_deref().and_then(crate::cli::app_bundle) {
        match relaunch_after_exit(&bundle) {
            Ok(()) => return app.exit(0),
            Err(e) => tracing::warn!("cannot start the relaunch helper ({e}), restarting the Tauri way"),
        }
    }
    app.request_restart();
}

/// Starts `sh` in its own process group, so it lives on when this process exits. It waits up to
/// 60 s (longer than the shutdown bound) for this pid to end, then runs `open <bundle>`. No `-n`:
/// with this instance gone, LaunchServices starts a new one in the pinned Dock tile.
#[cfg(target_os = "macos")]
fn relaunch_after_exit(bundle: &std::path::Path) -> std::io::Result<()> {
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};
    const SCRIPT: &str = r#"i=0; while kill -0 "$1" 2>/dev/null && [ "$i" -lt 600 ]; do sleep 0.1; i=$((i+1)); done; exec /usr/bin/open "$2""#;
    Command::new("/bin/sh")
        .args(["-c", SCRIPT, "sh", &std::process::id().to_string()])
        .arg(bundle)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .map(drop)
}
