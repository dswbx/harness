//! Tests with the real models. They run only if `HARNESS_VOICE_MODELS` points at a models dir
//! (for example `spikes/voice-parakeet/models`); else they pass without doing anything.
//!
//! ```text
//! HARNESS_VOICE_MODELS=$PWD/spikes/voice-parakeet/models cargo test -p harness-voice-helper --release
//! ```
//!
//! The fixtures are made with macOS `say` from made-up text.

use harness_voice::bundle;
use harness_voice::replay::Settings;
use harness_voice_helper::commands::{self, ModelBackend};
use harness_voice_helper::models::{DEFAULT_THREADS, Models};
use harness_voice_helper::protocol::{encode_pcm, serve};
use std::path::{Path, PathBuf};

const EN: &str = "Make this bigger. Move the login box next to API notes. Open the changes panel.";
const MIXED: &str = "Move this box to the right. Und mach die Schrift bitte etwas größer. Then delete the old note.";

fn models_dir() -> Option<PathBuf> {
    let dir = std::env::var_os("HARNESS_VOICE_MODELS").filter(|v| !v.is_empty()).map(PathBuf::from);
    if dir.is_none() {
        eprintln!("skipped: set HARNESS_VOICE_MODELS to run the model tests");
    }
    dir
}

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../harness-voice/tests/fixtures")
}

fn read(name: &str) -> Vec<f32> {
    harness_voice::audio::read_wav(&fixtures().join(name)).expect("fixture wav")
}

#[test]
fn transcribes_the_fixtures() {
    let Some(dir) = models_dir() else { return };
    let m = Models::load(&dir, DEFAULT_THREADS).expect("load models");
    assert_eq!(commands::transcribe_text(&read("en-commands.wav"), &m, &[]).expect("transcribe"), EN);
    assert_eq!(commands::transcribe_text(&read("bundle-mixed/audio.wav"), &m, &[]).expect("transcribe"), MIXED);
}

#[test]
fn serve_end_to_end() {
    let Some(dir) = models_dir() else { return };
    let audio = read("en-commands.wav");
    let mut lines = vec![r#"{"op":"load"}"#.to_string(), r#"{"op":"start","id":"rec-1","hotwords":["Login","API notes"]}"#.to_string()];
    // 100 ms chunks, like the webview sends.
    for (i, c) in audio.chunks(1600).enumerate() {
        lines.push(serde_json::json!({ "op": "audio", "id": "rec-1", "first_sample": i * 1600, "pcm": encode_pcm(c) }).to_string());
    }
    lines.push(r#"{"op":"stop","id":"rec-1"}"#.into());
    let input = lines.join("\n");
    let mut output = Vec::new();
    let code = serve(ModelBackend::new(Some(dir), DEFAULT_THREADS), input.as_bytes(), &mut output).expect("serve");
    assert_eq!(code, 0);
    let out: Vec<serde_json::Value> = String::from_utf8(output).expect("utf8").lines().map(|l| serde_json::from_str(l).expect("json")).collect();

    assert_eq!(out[0]["ev"], "ready", "{:?}", out[0]);
    assert!(out[0]["models"]["vad"].as_str().is_some_and(|v| v.starts_with("silero")), "{:?}", out[0]);
    assert!(!out.iter().any(|o| o["ev"] == "error" || o["d"]["k"] == "error"), "{out:?}");
    let d: Vec<&serde_json::Value> = out.iter().filter(|o| o["ev"] == "decision").map(|o| &o["d"]).collect();
    let finals: Vec<&str> = d.iter().filter(|d| d["k"] == "final").map(|d| d["text"].as_str().unwrap_or("")).collect();
    // Case may differ from the plain transcribe: the decode slices differ, and hotwords are on.
    assert_eq!(finals.join(" ").to_lowercase(), EN.to_lowercase());
    assert_eq!(finals.len(), 3, "one utterance per sentence: {finals:?}");
    let whys: Vec<&str> = d.iter().filter(|d| d["k"] == "close").map(|d| d["why"].as_str().unwrap_or("")).collect();
    assert_eq!(whys, ["vad", "vad", "stop"]);
    assert!(d.iter().filter(|d| d["k"] == "partial").count() >= 6);
    assert!(d.iter().any(|d| d["k"] == "lang"));
    let last = out.last().expect("output");
    assert_eq!(last["ev"], "stopped");
    assert_eq!(last["duration_ms"].as_u64(), Some(harness_voice::audio::samples_to_ms(audio.len())));
}

#[test]
fn fixture_bundle_replays_without_a_diff() {
    let Some(dir) = models_dir() else { return };
    let b = bundle::read(&fixtures().join("bundle-mixed")).expect("read bundle");
    let threads = b.meta.runtime.threads.map_or(DEFAULT_THREADS, |t| t as usize);
    let m = Models::load(&dir, threads).expect("load models");
    let diff = commands::replay_with(&b, Settings::Recorded, &m).expect("replay");
    assert!(diff.is_same(), "{diff}");

    // A changed setting shows up in the diff.
    let mut changed = b.clone();
    changed.meta.settings.vad_silence_ms = 300;
    let diff = commands::replay_with(&changed, Settings::Recorded, &m).expect("replay");
    assert!(!diff.is_same());
    assert!(diff.to_string().contains("\"silence_ms\":320"), "{diff}");
}
