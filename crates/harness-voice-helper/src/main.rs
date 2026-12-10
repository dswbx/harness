//! `harness-voice <mode>`. See `lib.rs`.
//!
//! ```text
//! harness-voice serve [--models <dir>] [--threads N]
//! harness-voice transcribe <wav> [--hotwords a,b] [--models <dir>] [--threads N]
//! harness-voice replay <bundle-dir> [--settings recorded|current] [--models <dir>] [--threads N]
//! harness-voice bundle <wav> <out-dir> [--actions <actions.jsonl>] [--labels r1=Login,b] [--models <dir>]
//! ```
//!
//! `--models` defaults to env `HARNESS_VOICE_MODELS`. `replay` exits 0 if nothing differs, 1 if
//! something differs, 2 on an error.

use harness_voice::replay::Settings;
use harness_voice::timeline::LabelRef;
use harness_voice_helper::commands::{self, ModelBackend};
use harness_voice_helper::models::{self, DEFAULT_THREADS, Models};
use harness_voice_helper::protocol::{Out, serve, write_out};
use std::path::PathBuf;
use std::process::ExitCode;

const USAGE: &str = "usage: harness-voice serve|transcribe <wav>|replay <bundle-dir>|bundle <wav> <out-dir> [--models <dir>] [--threads N] [--hotwords a,b] [--labels a,b] [--settings recorded|current] [--actions <file>]";

#[derive(Debug, Default, PartialEq)]
struct Args {
    mode: String,
    pos: Vec<String>,
    models: Option<PathBuf>,
    threads: Option<usize>,
    hotwords: Vec<String>,
    labels: Vec<String>,
    settings: Option<String>,
    actions: Option<PathBuf>,
}

fn list(s: &str) -> Vec<String> {
    s.split(',').map(|w| w.trim().to_string()).filter(|w| !w.is_empty()).collect()
}

fn parse_args(mut it: impl Iterator<Item = String>) -> Result<Args, String> {
    let mut a = Args { mode: it.next().unwrap_or_else(|| "serve".into()), ..Default::default() };
    while let Some(arg) = it.next() {
        let mut value = |name: &str| it.next().ok_or_else(|| format!("{name} needs a value"));
        match arg.as_str() {
            "--models" => a.models = Some(PathBuf::from(value("--models")?)),
            "--threads" => a.threads = Some(value("--threads")?.parse().ok().filter(|n| *n > 0).ok_or("--threads needs a number > 0")?),
            "--hotwords" => a.hotwords = list(&value("--hotwords")?),
            "--labels" => a.labels = list(&value("--labels")?),
            "--settings" => a.settings = Some(value("--settings")?),
            "--actions" => a.actions = Some(PathBuf::from(value("--actions")?)),
            other if other.starts_with("--") => return Err(format!("unknown flag {other:?}; {USAGE}")),
            _ => a.pos.push(arg),
        }
    }
    Ok(a)
}

/// `Login` or `r1=Login` (with the element id).
fn label_ref(s: &str) -> LabelRef {
    match s.split_once('=') {
        Some((id, label)) => LabelRef { id: Some(id.trim().to_string()), label: label.trim().to_string() },
        None => LabelRef { id: None, label: s.to_string() },
    }
}

fn run(a: Args) -> anyhow::Result<ExitCode> {
    let threads = a.threads.unwrap_or(DEFAULT_THREADS);
    let pos = |i: usize| a.pos.get(i).map(PathBuf::from).ok_or_else(|| anyhow::anyhow!("{USAGE}"));
    match a.mode.as_str() {
        "serve" => {
            let backend = ModelBackend::new(a.models.clone(), threads);
            let code = serve(backend, std::io::stdin().lock(), std::io::stdout().lock())?;
            Ok(ExitCode::from(code as u8))
        }
        "transcribe" => {
            print!("{}", commands::transcribe(&pos(0)?, &models::models_dir(a.models.clone())?, threads, &a.hotwords)?);
            Ok(ExitCode::SUCCESS)
        }
        "replay" => {
            let settings = match a.settings.as_deref() {
                None => Settings::Recorded,
                Some(s) => Settings::parse(s).ok_or_else(|| anyhow::anyhow!("--settings is recorded or current"))?,
            };
            let diff = commands::replay(&pos(0)?, settings, &models::models_dir(a.models.clone())?, a.threads)?;
            print!("{diff}");
            Ok(if diff.is_same() { ExitCode::SUCCESS } else { ExitCode::from(1) })
        }
        "bundle" => {
            let m = Models::load(&models::models_dir(a.models.clone())?, threads)?;
            let labels: Vec<LabelRef> = a.labels.iter().map(|l| label_ref(l)).collect();
            let out = pos(1)?;
            commands::make_bundle(&pos(0)?, &out, a.actions.as_deref(), &labels, &m)?;
            println!("wrote {}", out.display());
            Ok(ExitCode::SUCCESS)
        }
        other => anyhow::bail!("unknown mode {other:?}; {USAGE}"),
    }
}

fn main() -> ExitCode {
    let args = match parse_args(std::env::args().skip(1)) {
        Ok(a) => a,
        Err(message) => {
            let _ = write_out(&mut std::io::stdout().lock(), &Out::Error { id: None, message });
            return ExitCode::from(2);
        }
    };
    let serve_mode = args.mode == "serve";
    match run(args) {
        Ok(code) => code,
        Err(err) => {
            if serve_mode {
                // Stdout closed (the Harness went away) or stdin broke: nothing left to answer.
                eprintln!("harness-voice: io error: {err:#}");
            } else {
                eprintln!("harness-voice: {err:#}");
            }
            ExitCode::from(2)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(args: &[&str]) -> Result<Args, String> {
        parse_args(args.iter().map(|s| s.to_string()))
    }

    #[test]
    fn parses_args() {
        assert_eq!(parse(&[]).expect("ok").mode, "serve");
        let a = parse(&["transcribe", "a.wav", "--hotwords", "Login, API notes", "--threads", "2"]).expect("ok");
        assert_eq!((a.pos, a.hotwords, a.threads), (vec!["a.wav".to_string()], vec!["Login".to_string(), "API notes".to_string()], Some(2)));
        let a = parse(&["replay", "dir", "--settings", "current", "--models", "/m"]).expect("ok");
        assert_eq!((a.settings.as_deref(), a.models), (Some("current"), Some(PathBuf::from("/m"))));
        assert!(parse(&["serve", "--threads", "0"]).is_err());
        assert!(parse(&["serve", "--models"]).is_err());
        assert!(parse(&["serve", "--x"]).is_err());
        assert_eq!(label_ref("r1=Login"), LabelRef { id: Some("r1".into()), label: "Login".into() });
        assert_eq!(label_ref("Login").id, None);
    }
}
