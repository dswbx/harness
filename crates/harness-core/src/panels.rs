//! File-backed panels (ADR 0023): Markdown or HTML files the Agent writes into its Session's `panels/`
//! folder, shown by `render_ui` items that name them with `source`. Path checks, reads, and the
//! watcher that tells windows a file changed.

use std::collections::BTreeSet;
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc;
use std::time::Duration;

/// The folder in the Session Directory.
pub const DIR: &str = "panels";

/// How long the watcher waits for quiet before it reports changed files.
pub const DEBOUNCE: Duration = Duration::from_millis(200);

/// Largest source file the Harness reads.
pub const MAX_BYTES: u64 = 1_000_000;

/// File types a source can have: Markdown, HTML shown in the Html frame, or a render_ui tree
/// (`{"root": node}`, the format of a Shared Artifact's `ui.json`).
const EXTENSIONS: [&str; 3] = [".md", ".html", ".json"];

/// Whether `name` ends in a source file type.
fn is_source(name: &str) -> bool {
    EXTENSIONS.iter().any(|e| name.ends_with(e))
}

/// Checks a `source` name: relative to the panels folder, `/` separated, no `..`, ending in `.md`,
/// `.html` or `.json`.
pub fn check_name(name: &str) -> anyhow::Result<()> {
    let p = Path::new(name);
    anyhow::ensure!(
        !name.is_empty() && p.components().all(|c| matches!(c, Component::Normal(_))),
        "source {name:?} must be a file name relative to panels_dir, e.g. \"progress.md\" or \"upgrade/progress.md\""
    );
    anyhow::ensure!(is_source(name), "source {name:?} must be a Markdown (.md), HTML (.html) or render_ui tree (.json) file");
    Ok(())
}

/// The file a `source` name points to, checked to be inside `dir`.
pub fn source_path(dir: &Path, name: &str) -> anyhow::Result<PathBuf> {
    check_name(name)?;
    crate::fsutil::resolve_below_via_ancestor(dir, &dir.join(name)).ok_or_else(|| crate::error::policy_denied(format!("source {name:?} is outside panels_dir")))
}

/// The real path of a source file that exists, for opening it in the user's editor: checked as
/// `source_path` (relative, no `..`, a source file type, and after symbolic links still inside `dir`).
pub fn existing_path(dir: &Path, name: &str) -> anyhow::Result<PathBuf> {
    let path = source_path(dir, name)?;
    match std::fs::metadata(&path) {
        Ok(m) if m.is_file() => Ok(path),
        _ => Err(crate::error::not_found(format!("source {name:?} does not exist in panels_dir"))),
    }
}

/// The directory entry a `source` name points to, for removing it: the name is checked and the
/// folder it is in is resolved (it must be inside `dir`), but the entry itself is not, so a symbolic
/// link stays the link and is not followed to its target.
pub fn entry_path(dir: &Path, name: &str) -> anyhow::Result<PathBuf> {
    check_name(name)?;
    let full = dir.join(name);
    let (parent, leaf) = full.parent().zip(full.file_name()).ok_or_else(|| crate::error::invalid(format!("source {name:?} has no file name")))?;
    let root = dir.canonicalize()?;
    let real = parent.canonicalize().map_err(|_| crate::error::not_found(format!("source {name:?} does not exist in panels_dir")))?;
    if !real.starts_with(&root) {
        return Err(crate::error::policy_denied(format!("source {name:?} is outside panels_dir")));
    }
    Ok(real.join(leaf))
}

/// A source file's text and a hash of it (sha256, hex).
pub fn read(dir: &Path, name: &str) -> anyhow::Result<(String, String)> {
    let path = source_path(dir, name)?;
    std::fs::metadata(&path).map_err(|_| crate::error::not_found(format!("source {name:?} does not exist in panels_dir ({})", dir.display())))?;
    read_file(&path).map_err(|e| anyhow::anyhow!("source {name:?} {e:#}"))
}

/// A text file of at most `MAX_BYTES` and its sha256 (hex). The caller checks where it is.
pub fn read_file(path: &Path) -> anyhow::Result<(String, String)> {
    use sha2::{Digest, Sha256};
    let meta = std::fs::metadata(path).map_err(|e| anyhow::anyhow!("could not be read: {e}"))?;
    anyhow::ensure!(meta.is_file(), "is not a file");
    anyhow::ensure!(meta.len() <= MAX_BYTES, "is larger than 1 MB");
    let content = std::fs::read_to_string(path).map_err(|e| anyhow::anyhow!("could not be read: {e}"))?;
    let hash = format!("{:x}", Sha256::digest(content.as_bytes()));
    Ok((content, hash))
}

/// When a file was last written (ms epoch); `None` when it cannot be read.
pub fn file_mtime_ms(path: &Path) -> Option<i64> {
    let modified = std::fs::metadata(path).ok()?.modified().ok()?;
    Some(modified.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as i64)
}

/// When a source file was last written (ms epoch); `None` when it cannot be read.
pub fn mtime_ms(dir: &Path, name: &str) -> Option<i64> {
    file_mtime_ms(&source_path(dir, name).ok()?)
}

/// Watches a panels folder (recursively) while it lives; dropping it stops the watch.
pub struct Watcher {
    _inner: notify::RecommendedWatcher,
}

/// Calls `on_change` with the name of each source file (`.md`, `.html`, `.json`) under `dir` that changed, once per burst of
/// writes: after `debounce` without a new change.
pub fn watch(dir: &Path, debounce: Duration, on_change: impl Fn(String) + Send + 'static) -> anyhow::Result<Watcher> {
    watch_with(dir, debounce, |name| is_source(name).then(|| name.to_owned()), on_change)
}

/// Watches `dir` recursively. `accept` maps the `/`-separated path of each changed file (relative
/// to `dir`) to a key, or `None` to ignore it; `on_change` gets each key once per burst of writes:
/// after `debounce` without a new change.
pub fn watch_with(
    dir: &Path,
    debounce: Duration,
    accept: impl Fn(&str) -> Option<String> + Send + 'static,
    on_change: impl Fn(String) + Send + 'static,
) -> anyhow::Result<Watcher> {
    use notify::Watcher as _;
    let real_dir = dir.canonicalize()?;
    let dir = dir.to_owned();
    let (tx, rx) = mpsc::channel::<PathBuf>();
    let mut inner = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        let Ok(event) = res else { return };
        if matches!(event.kind, notify::EventKind::Access(_)) {
            return;
        }
        for p in event.paths {
            let _ = tx.send(p);
        }
    })?;
    inner.watch(&real_dir, notify::RecursiveMode::Recursive)?;
    let name_of = move |p: &Path| -> Option<String> {
        let rel = p.strip_prefix(&real_dir).or_else(|_| p.strip_prefix(&dir)).ok()?;
        let name = rel.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/");
        accept(&name)
    };
    // Ends when the watcher (holding the sender) is dropped.
    std::thread::Builder::new().name("panels-watch".into()).spawn(move || report_bursts(&rx, debounce, name_of, on_change))?;
    Ok(Watcher { _inner: inner })
}

/// Reads changed paths from `rx` until its senders are gone and calls `on_change` with each key
/// once per burst: the paths that arrive with no gap of `debounce` between them.
fn report_bursts(rx: &mpsc::Receiver<PathBuf>, debounce: Duration, name_of: impl Fn(&Path) -> Option<String>, on_change: impl Fn(String)) {
    while let Ok(first) = rx.recv() {
        let mut changed = BTreeSet::new();
        changed.extend(name_of(&first));
        let gone = loop {
            match rx.recv_timeout(debounce) {
                Ok(p) => changed.extend(name_of(&p)),
                Err(mpsc::RecvTimeoutError::Timeout) => break false,
                Err(mpsc::RecvTimeoutError::Disconnected) => break true,
            }
        };
        for name in changed {
            on_change(name);
        }
        if gone {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[test]
    fn names_stay_inside_the_folder() {
        let d = tempfile::tempdir().unwrap();
        let panels = d.path().join("panels");
        std::fs::create_dir_all(panels.join("sub")).unwrap();
        std::fs::write(panels.join("a.md"), "a").unwrap();
        std::fs::write(panels.join("b.html"), "<p>b</p>").unwrap();
        std::fs::write(d.path().join("secret.md"), "s").unwrap();
        std::os::unix::fs::symlink(d.path().join("secret.md"), panels.join("link.md")).unwrap();
        std::os::unix::fs::symlink(d.path(), panels.join("out")).unwrap();
        std::os::unix::fs::symlink(d.path().join("new.md"), panels.join("dangling.md")).unwrap();

        assert!(source_path(&panels, "a.md").is_ok());
        assert!(source_path(&panels, "sub/new.md").is_ok(), "a file that does not exist yet");
        assert!(source_path(&panels, "sub/deeper/new.md").is_ok());
        assert!(source_path(&panels, "sub/board.html").is_ok());
        for bad in [
            "../secret.md",
            "sub/../../secret.md",
            "/etc/x.md",
            "",
            "a.txt",
            "a.htm",
            "a.js",
            "a.html.txt",
            "./a.md",
            "link.md",
            "out/secret.md",
            "dangling.md",
        ] {
            assert!(source_path(&panels, bad).is_err(), "{bad}");
        }
        assert_eq!(read(&panels, "a.md").unwrap().0, "a");
        assert_eq!(read(&panels, "b.html").unwrap().0, "<p>b</p>");
        assert!(mtime_ms(&panels, "b.html").is_some());
        assert!(read(&panels, "missing.md").unwrap_err().to_string().contains("does not exist"));
        std::fs::create_dir_all(panels.join("canvas")).unwrap();
        std::fs::write(panels.join("canvas/x.html"), "<p>x</p>").unwrap();
        assert_eq!(existing_path(&panels, "canvas/x.html").unwrap(), panels.canonicalize().unwrap().join("canvas/x.html"));
        for bad in ["../x.html", "canvas/../../secret.md", "/etc/x.md", "link.md", "out/secret.md", "dangling.md", "canvas/missing.html", "sub"] {
            assert!(existing_path(&panels, bad).is_err(), "{bad}");
        }
        assert!(existing_path(&panels, "canvas/missing.html").unwrap_err().to_string().contains("does not exist"));
        assert!(crate::fsutil::resolve_below_via_ancestor(&panels, &panels).is_none(), "the folder itself is not a file in it");
        assert!(crate::fsutil::resolve_below_via_ancestor(&panels, &d.path().join("secret.md")).is_none());
    }

    /// Waits until `seen` holds at least `n` names. The deadline only guards against a hang.
    fn wait_for(seen: &Mutex<Vec<String>>, n: usize) {
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        while seen.lock().unwrap().len() < n {
            assert!(std::time::Instant::now() < deadline, "only saw {:?}", seen.lock().unwrap());
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn one_event_per_burst_of_writes() {
        let root = Path::new("/made-up/panels");
        let name_of = move |p: &Path| p.strip_prefix(root).ok()?.to_str().filter(|n| is_source(n)).map(str::to_owned);
        let seen = Arc::new(Mutex::new(Vec::new()));
        let start = |debounce: Duration| {
            let (tx, rx) = mpsc::channel();
            let s = seen.clone();
            (tx, std::thread::spawn(move || report_bursts(&rx, debounce, name_of, move |n| s.lock().unwrap().push(n))))
        };

        // Changes closer together than the debounce are one burst; a debounce no test outlives keeps
        // it open however slow the machine is, until the sender goes.
        let (tx, reader) = start(Duration::from_secs(3600));
        for name in ["p.md", "p.md", "notes.txt", "p.md"] {
            tx.send(root.join(name)).unwrap();
            std::thread::sleep(Duration::from_millis(20));
        }
        drop(tx);
        reader.join().unwrap();
        assert_eq!(*seen.lock().unwrap(), vec!["p.md".to_owned()]);

        // Quiet for the debounce ends a burst, and the next change is a new event.
        let (tx, reader) = start(DEBOUNCE);
        tx.send(root.join("sub/q.md")).unwrap();
        wait_for(&seen, 2);
        assert_eq!(*seen.lock().unwrap(), vec!["p.md".to_owned(), "sub/q.md".to_owned()]);
        tx.send(root.join("sub/board.html")).unwrap();
        wait_for(&seen, 3);
        drop(tx);
        reader.join().unwrap();
        assert_eq!(*seen.lock().unwrap(), vec!["p.md".to_owned(), "sub/q.md".to_owned(), "sub/board.html".to_owned()]);
    }

    #[test]
    fn watch_reports_source_files_in_the_folder() {
        let d = tempfile::tempdir().unwrap();
        let panels = d.path().join("panels");
        std::fs::create_dir_all(panels.join("sub")).unwrap();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let s = seen.clone();
        let _w = watch(&panels, DEBOUNCE, move |n| s.lock().unwrap().push(n)).unwrap();
        std::thread::sleep(Duration::from_millis(150));
        std::fs::write(panels.join("notes.txt"), "ignored").unwrap();
        std::fs::write(panels.join("p.md"), "p").unwrap();
        wait_for(&seen, 1);
        std::fs::write(panels.join("sub/q.md"), "q").unwrap();
        std::fs::write(panels.join("sub/board.html"), "<p>b</p>").unwrap();
        let want = BTreeSet::from(["p.md".to_owned(), "sub/q.md".to_owned(), "sub/board.html".to_owned()]);
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        loop {
            let got: BTreeSet<String> = seen.lock().unwrap().iter().cloned().collect();
            if got == want {
                break;
            }
            assert!(got.is_subset(&want), "unexpected names in {got:?}");
            assert!(std::time::Instant::now() < deadline, "only saw {got:?}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn watch_with_maps_and_filters_paths() {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(d.path().join("a")).unwrap();
        std::fs::create_dir_all(d.path().join("b")).unwrap();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let s = seen.clone();
        // Key: the folder of a file; files named `skip` are ignored.
        let accept = |name: &str| name.split_once('/').filter(|(_, file)| *file != "skip").map(|(k, _)| k.to_owned());
        let _w = watch_with(d.path(), DEBOUNCE, accept, move |k| s.lock().unwrap().push(k)).unwrap();
        std::thread::sleep(Duration::from_millis(150));
        std::fs::write(d.path().join("a/one.md"), "1").unwrap();
        std::fs::write(d.path().join("a/two.json"), "2").unwrap();
        std::fs::write(d.path().join("b/skip"), "x").unwrap();
        std::thread::sleep(Duration::from_millis(900));
        assert_eq!(*seen.lock().unwrap(), vec!["a".to_owned()], "one key per burst, ignored paths dropped");
    }
}
