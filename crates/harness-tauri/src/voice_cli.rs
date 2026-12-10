//! `harness voice ...`: look at Voice Bundles (ADR 0044) from a terminal, to debug a wrong
//! transcript. Runs in `main.rs` before Tauri starts, like `mcp-shim`. It finds the data dir like
//! the app does (`HARNESS_HOME`, else `~/.harness`, or `~/.harness-dev` in a dev build).
//!
//! - `harness voice list`: the Sessions that have recordings.
//! - `harness voice list <session>`: the recordings of a Session: start time, length, outcome, counts.
//! - `harness voice replay <session> <recording>` (or `replay <bundle dir>`): runs the helper's
//!   replay on the bundle and passes its diff and exit code through (0 same, 1 differs, 2 error).
//!
//! `<session>` is a Session id or the path of a Session Directory. It only reads: output goes to
//! stdout, and nothing is written into the bundle. Guide: `docs/debugging.md`.

use std::ffi::OsString;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use harness_core::voice::bundle::{DIR as VOICE_DIR, valid_id};
use harness_core::voice::install::{HELPER_ENV, HELPER_EXE, helper_root, models_dir};
use harness_voice::Decision;
use harness_voice::bundle::{self as files, OutcomeState, RecordingMeta};

pub const USAGE: &str = "Usage: harness voice <command>

Commands:
  list                                List the Sessions that have voice recordings
  list <session>                      List the voice recordings of a Session
  replay <session> <recording> [--settings recorded|current]
  replay <bundle dir> [--settings recorded|current]
                                      Run a recording again and show what differs

<session> is a Session id or the path of its folder. The data dir is $HARNESS_HOME, else
~/.harness (~/.harness-dev for a dev build). Replay needs the voice helper: the one voice input
downloaded, or $HARNESS_VOICE_HELPER. Models: $HARNESS_VOICE_MODELS, else <data dir>/models.

Exit codes: 0 ok (replay: same result), 1 replay differs, 2 error.";

const EXIT_ERROR: i32 = 2;

#[derive(Debug, PartialEq, Eq)]
enum Cmd {
    Help,
    Sessions,
    List(String),
    /// One path to a bundle, or a Session and a recording id.
    Replay {
        target: Vec<String>,
        settings: String,
    },
}

fn parse(args: &[String]) -> Result<Cmd, String> {
    let Some((first, rest)) = args.split_first() else { return Ok(Cmd::Help) };
    if rest.iter().any(|a| a == "-h" || a == "--help") {
        return Ok(Cmd::Help);
    }
    match (first.as_str(), rest) {
        ("-h" | "--help" | "help", _) => Ok(Cmd::Help),
        ("list", []) => Ok(Cmd::Sessions),
        ("list", [session]) => Ok(Cmd::List(session.clone())),
        ("list", _) => Err("list takes at most one Session".into()),
        ("replay", rest) => {
            let mut target = Vec::new();
            let mut settings = "recorded".to_owned();
            let mut it = rest.iter();
            while let Some(a) = it.next() {
                match a.as_str() {
                    "--settings" => {
                        settings = it.next().filter(|s| *s == "recorded" || *s == "current").ok_or("--settings is recorded or current")?.clone();
                    }
                    f if f.starts_with("--") => return Err(format!("unknown option '{f}'")),
                    _ => target.push(a.clone()),
                }
            }
            if target.is_empty() || target.len() > 2 {
                return Err("replay takes <session> <recording>, or <bundle dir>".into());
            }
            Ok(Cmd::Replay { target, settings })
        }
        (other, _) => Err(format!("unknown voice command '{other}'")),
    }
}

/// The data dir of this build, as the app finds it.
fn data_dir() -> Result<PathBuf, String> {
    let home = std::env::home_dir().ok_or("no home folder")?;
    Ok(harness_core::host::default_data_dir(home, std::env::var_os("HARNESS_HOME"), cfg!(debug_assertions)))
}

/// A Session Directory from an id (in `<data>/sessions/`) or a path.
fn session_dir(data: &Path, arg: &str) -> Result<PathBuf, String> {
    let path = Path::new(arg);
    if path.join("session.json").is_file() {
        return Ok(path.to_path_buf());
    }
    let plain = !arg.is_empty() && arg != "." && arg != ".." && !arg.contains('/');
    let dir = data.join("sessions").join(arg);
    if plain && dir.join("session.json").is_file() {
        return Ok(dir);
    }
    Err(format!("no Session '{arg}' in {} (give an id or a Session folder)", data.join("sessions").display()))
}

/// A bundle dir from `<bundle dir>` or `<session> <recording>`.
fn bundle_dir(data: &Path, target: &[String]) -> Result<PathBuf, String> {
    match target {
        [one] => {
            let dir = PathBuf::from(one);
            if dir.join(files::RECORDING_FILE).is_file() { Ok(dir) } else { Err(format!("{one}: not a Voice Bundle (no {})", files::RECORDING_FILE)) }
        }
        [session, rec] => {
            let dir = session_dir(data, session)?;
            let bundle = dir.join(VOICE_DIR).join(rec);
            if valid_id(rec) && bundle.join(files::RECORDING_FILE).is_file() {
                Ok(bundle)
            } else {
                Err(format!("no recording '{rec}' in {}", dir.join(VOICE_DIR).display()))
            }
        }
        _ => Err("replay takes <session> <recording>, or <bundle dir>".into()),
    }
}

/// The helper: `$HARNESS_VOICE_HELPER`, else the newest one voice input downloaded.
fn helper(data: &Path) -> Result<PathBuf, String> {
    if let Some(p) = std::env::var_os(HELPER_ENV).filter(|v| !v.is_empty()) {
        let p = PathBuf::from(p);
        return if p.is_file() { Ok(p) } else { Err(format!("{HELPER_ENV}={} is not a file", p.display())) };
    }
    let root = helper_root(data);
    let newest = std::fs::read_dir(&root)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path().join(HELPER_EXE))
        .filter(|p| p.is_file())
        .max_by_key(|p| std::fs::metadata(p).and_then(|m| m.modified()).ok());
    newest.ok_or_else(|| format!("no voice helper in {}: turn voice input on in Settings, or set {HELPER_ENV}", root.display()))
}

/// `m:ss.s`.
fn duration(ms: u64) -> String {
    format!("{}:{:04.1}", ms / 60_000, (ms % 60_000) as f64 / 1000.0)
}

fn outcome(meta: &RecordingMeta) -> String {
    let Some(o) = &meta.outcome else { return "open".into() };
    let state = match o.state {
        OutcomeState::Sent => "sent",
        OutcomeState::Cancelled => "cancelled",
        OutcomeState::Discarded => "discarded",
        OutcomeState::Failed => "failed",
        OutcomeState::Unknown => "unknown",
    };
    let mut s = state.to_owned();
    if let Some(turn) = &o.turn_id {
        let _ = write!(s, " turn {turn}");
    }
    if let Some(seq) = o.seq {
        let _ = write!(s, " seq {seq}");
    }
    if let Some(e) = &o.error {
        let short: String = e.chars().take(60).collect();
        let _ = write!(s, ": {short}{}", if short.len() < e.len() { "…" } else { "" });
    }
    s
}

fn audio(dir: &Path, meta: &RecordingMeta) -> String {
    if let Some(at) = meta.audio.pruned_at_ms {
        return format!("pruned {}", crate::logs::utc_day(at as i64));
    }
    match std::fs::metadata(files::audio_path(dir)) {
        Ok(m) => format!("{} KB", m.len().div_ceil(1024)),
        Err(_) => "missing".into(),
    }
}

/// The table of a Session's recordings, oldest first.
fn list_text(session: &Path) -> String {
    let title = std::fs::read(session.join("session.json"))
        .ok()
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
        .and_then(|v| v.get("title").and_then(|t| t.as_str()).map(str::to_owned))
        .unwrap_or_default();
    let mut out = format!("Session {title:?}\n{}\n\n", session.display());
    let mut recs: Vec<PathBuf> = std::fs::read_dir(session.join(VOICE_DIR)).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
    if recs.is_empty() {
        out.push_str("No voice recordings.\n");
        return out;
    }
    // Ids are `rec_<uuid v7>`: by name is by start time.
    recs.sort();
    let _ = writeln!(
        out,
        "{:<36}  {:<19}  {:>7}  {:>4}  {:>5}  {:>7}  {:>6}  {:<10}  outcome",
        "recording", "started (UTC)", "length", "utts", "words", "actions", "errors", "audio"
    );
    for dir in recs {
        let id = dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let meta = match files::read_meta(&dir) {
            Ok(m) => m,
            Err(e) => {
                let _ = writeln!(out, "{id:<36}  cannot read {}: {e}", files::RECORDING_FILE);
                continue;
            }
        };
        let decisions = files::read_decisions(&dir).unwrap_or_default();
        let utts = decisions.iter().filter(|d| matches!(d, Decision::Final { .. })).count();
        let words: usize = decisions.iter().map(|d| if let Decision::Final { words, .. } = d { words.len() } else { 0 }).sum();
        let errors = decisions.iter().filter(|d| matches!(d, Decision::Error { .. })).count();
        let actions = files::read_actions(&dir).map(|a| a.len()).unwrap_or(0);
        let started = meta.started_at_ms.map_or_else(|| "-".to_owned(), |t| crate::logs::utc_time(t as i64));
        let length = meta.duration_ms.map_or_else(|| "-".to_owned(), duration);
        let _ = writeln!(
            out,
            "{id:<36}  {started:<19}  {length:>7}  {utts:>4}  {words:>5}  {actions:>7}  {errors:>6}  {:<10}  {}",
            audio(&dir, &meta),
            outcome(&meta)
        );
    }
    out
}

/// The Sessions with a `voice/` folder: id, number of recordings, title.
fn sessions_text(data: &Path) -> String {
    let root = data.join("sessions");
    let mut rows: Vec<(String, usize, String)> = std::fs::read_dir(&root)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let n = std::fs::read_dir(e.path().join(VOICE_DIR)).ok()?.flatten().filter(|r| r.path().is_dir()).count();
            let title = std::fs::read(e.path().join("session.json"))
                .ok()
                .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
                .and_then(|v| v.get("title").and_then(|t| t.as_str()).map(str::to_owned))
                .unwrap_or_default();
            (n > 0).then(|| (e.file_name().to_string_lossy().into_owned(), n, title))
        })
        .collect();
    rows.sort();
    let mut out = format!("{}\n\n", root.display());
    if rows.is_empty() {
        out.push_str("No Session has voice recordings.\n");
        return out;
    }
    let _ = writeln!(out, "{:<36}  {:>10}  title", "session", "recordings");
    for (id, n, title) in rows {
        let _ = writeln!(out, "{id:<36}  {n:>10}  {title:?}");
    }
    out
}

/// Runs the helper's replay on a bundle; returns its exit code.
fn replay(data: &Path, bundle: &Path, settings: &str) -> Result<i32, String> {
    let exe = helper(data)?;
    let models = std::env::var_os("HARNESS_VOICE_MODELS").filter(|v| !v.is_empty()).map_or_else(|| models_dir(data), PathBuf::from);
    println!("bundle:   {}\nhelper:   {}\nmodels:   {}\nsettings: {settings}\n", bundle.display(), exe.display(), models.display());
    use std::io::Write as _;
    let _ = std::io::stdout().flush();
    let status = std::process::Command::new(&exe)
        .arg("replay")
        .arg(bundle)
        .args(["--settings", settings])
        .arg("--models")
        .arg(&models)
        .status()
        .map_err(|e| format!("running {}: {e}", exe.display()))?;
    Ok(status.code().unwrap_or(EXIT_ERROR))
}

/// `harness voice <args>`: returns the exit code.
pub fn run(args: &[OsString]) -> i32 {
    let args: Vec<String> = args.iter().map(|a| a.to_string_lossy().into_owned()).collect();
    let cmd = match parse(&args) {
        Ok(cmd) => cmd,
        Err(e) => {
            eprintln!("harness voice: {e}\n\n{USAGE}");
            return EXIT_ERROR;
        }
    };
    let result = (|| {
        let data = data_dir()?;
        match cmd {
            Cmd::Help => {
                println!("{USAGE}");
                Ok(0)
            }
            Cmd::Sessions => {
                print!("{}", sessions_text(&data));
                Ok(0)
            }
            Cmd::List(session) => {
                print!("{}", list_text(&session_dir(&data, &session)?));
                Ok(0)
            }
            Cmd::Replay { target, settings } => replay(&data, &bundle_dir(&data, &target)?, &settings),
        }
    })();
    result.unwrap_or_else(|e: String| {
        eprintln!("harness voice: {e}");
        EXIT_ERROR
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use harness_voice::bundle::{AudioInfo, Bundle, Outcome};
    use harness_voice::decision::FinalWord;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn parses_args() {
        assert_eq!(parse(&[]), Ok(Cmd::Help));
        assert_eq!(parse(&s(&["list"])), Ok(Cmd::Sessions));
        assert_eq!(parse(&s(&["list", "s1"])), Ok(Cmd::List("s1".into())));
        assert_eq!(parse(&s(&["replay", "s1", "rec_1"])), Ok(Cmd::Replay { target: s(&["s1", "rec_1"]), settings: "recorded".into() }));
        assert_eq!(parse(&s(&["replay", "/b", "--settings", "current"])), Ok(Cmd::Replay { target: s(&["/b"]), settings: "current".into() }));
        assert_eq!(parse(&s(&["replay", "s1", "--help"])), Ok(Cmd::Help));
        for bad in [&["replay"][..], &["replay", "a", "b", "c"], &["replay", "a", "--settings", "x"], &["replay", "a", "--x"], &["list", "a", "b"], &["nope"]] {
            assert!(parse(&s(bad)).is_err(), "{bad:?}");
        }
    }

    /// A made-up Session with one recording that was sent and one whose audio was pruned.
    fn made_up(data: &Path) -> PathBuf {
        let session = data.join("sessions/s-made-up");
        std::fs::create_dir_all(&session).unwrap();
        std::fs::write(session.join("session.json"), r#"{"id":"s-made-up","title":"Made-up board"}"#).unwrap();
        let word = |w: &str, s: u64| FinalWord { w: w.into(), s, e: s + 200, clamped: false };
        let sent = Bundle {
            meta: RecordingMeta {
                id: "rec_01".into(),
                started_at_ms: Some(1_796_897_730_000),
                duration_ms: Some(4_250),
                outcome: Some(Outcome { turn_id: Some("t-7".into()), seq: Some(42), ..Outcome::new(OutcomeState::Sent, 1) }),
                ..Default::default()
            },
            audio: Some(vec![0.0; 1600]),
            decisions: vec![Decision::Final {
                utt: 1,
                t: 0,
                start: 0,
                end: 900,
                decode_ms: 1,
                text: "make it red".into(),
                words: vec![word("make", 0), word("it", 300), word("red", 600)],
            }],
            ..Default::default()
        };
        files::write(&session.join("voice/rec_01"), &sent).unwrap();
        let pruned = Bundle {
            meta: RecordingMeta {
                id: "rec_02".into(),
                outcome: Some(Outcome { error: Some("the app quit while recording".into()), ..Outcome::new(OutcomeState::Failed, 1) }),
                audio: AudioInfo { bytes: Some(10), pruned_at_ms: Some(1_796_897_730_000) },
                ..Default::default()
            },
            decisions: vec![Decision::host_error(10, "the voice helper exited")],
            ..Default::default()
        };
        files::write(&session.join("voice/rec_02"), &pruned).unwrap();
        session
    }

    #[test]
    fn lists_sessions_and_recordings() {
        let tmp = tempfile::tempdir().unwrap();
        let session = made_up(tmp.path());
        std::fs::create_dir_all(tmp.path().join("sessions/s-no-voice")).unwrap();
        let text = sessions_text(tmp.path());
        assert!(text.contains("s-made-up") && text.contains("\"Made-up board\""), "{text}");
        assert!(!text.contains("s-no-voice"), "{text}");

        let text = list_text(&session);
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines[0], "Session \"Made-up board\"");
        assert!(lines[3].starts_with("recording"), "{text}");
        let sent = lines[4];
        for part in ["rec_01", "2026-12-10 10:15:30", "0:04.2", "     3  ", "4 KB", "sent turn t-7 seq 42"] {
            assert!(sent.contains(part), "{part:?} in {sent:?}");
        }
        assert!(!text.contains("make it red"), "no transcript text in the list");
        let failed = lines[5];
        for part in ["rec_02", "pruned 2026-12-10", "failed: the app quit while recording"] {
            assert!(failed.contains(part), "{part:?} in {failed:?}");
        }
    }

    #[test]
    fn finds_sessions_and_bundles() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path();
        let session = made_up(data);
        assert_eq!(session_dir(data, "s-made-up").unwrap(), session);
        assert_eq!(session_dir(data, &session.display().to_string()).unwrap(), session);
        assert!(session_dir(data, "nope").is_err());
        assert!(session_dir(data, "..").is_err());
        assert_eq!(bundle_dir(data, &s(&["s-made-up", "rec_01"])).unwrap(), session.join("voice/rec_01"));
        let path = session.join("voice/rec_02").display().to_string();
        assert_eq!(bundle_dir(data, &[path]).unwrap(), session.join("voice/rec_02"));
        assert!(bundle_dir(data, &s(&["s-made-up", "rec_../../x"])).is_err());
        assert!(bundle_dir(data, &s(&["s-made-up", "rec_99"])).is_err());
        assert!(bundle_dir(data, &[session.display().to_string()]).is_err(), "a Session folder is not a bundle");
    }
}
