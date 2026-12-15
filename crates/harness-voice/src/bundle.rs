//! The Voice Bundle: one recording on disk, in `voice/<recording id>/` of the Session Directory.
//!
//! - `audio.wav`: the exact 16 kHz mono s16 samples the helper decoded. Retention may prune it.
//! - `recording.json`: settings, model ids, clock mapping, outcome ([`RecordingMeta`]). Mutable.
//! - `decisions.jsonl`: one [`Decision`] per line.
//! - `actions.jsonl`: one raw UI action ([`VoiceAction`]) per line.
//! - `timeline.md`: exactly what the Agent received.
//!
//! The core writes bundles; the helper reads them for replay. Every field may be missing in an
//! older file, so all of them have serde defaults.

use crate::audio;
use crate::config::PipelineConfig;
use crate::decision::Decision;
use crate::timeline::{LabelRef, VoiceAction};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Path, PathBuf};

pub const AUDIO_FILE: &str = "audio.wav";
pub const RECORDING_FILE: &str = "recording.json";
pub const DECISIONS_FILE: &str = "decisions.jsonl";
pub const ACTIONS_FILE: &str = "actions.jsonl";
pub const TIMELINE_FILE: &str = "timeline.md";

/// Version of `recording.json`. Bump it only with a reader for the old shape.
pub const RECORDING_VERSION: u32 = 1;

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct RecordingMeta {
    pub v: u32,
    pub id: String,
    pub session_id: Option<String>,
    pub thread_id: Option<String>,
    /// Where the user spoke, for example `chat` or `canvas.pin`.
    pub surface: Option<String>,
    /// Wall clock (Unix ms) of the first sample.
    pub started_at_ms: Option<u64>,
    /// App version.
    pub app: Option<String>,
    /// Helper version.
    pub helper: Option<String>,
    pub models: ModelsInfo,
    pub runtime: RuntimeInfo,
    pub settings: PipelineConfig,
    pub hotwords: Vec<String>,
    /// Labels on screen at the start, for label fixes (with ids where known).
    pub labels: Vec<LabelRef>,
    /// The user's word list (Settings › Voice) at the start: hotwords, and the text says these words
    /// for near matches (`word_fix`). Older files: none.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub words: Vec<String>,
    pub input: InputInfo,
    /// The Frontend's clock mapping (audio frames to `performance.now()`), as it sent it.
    pub clock: serde_json::Value,
    pub duration_ms: Option<u64>,
    pub outcome: Option<Outcome>,
    pub audio: AudioInfo,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ModelsInfo {
    pub asr: Option<AsrModel>,
    pub vad: Option<VadModel>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct AsrModel {
    pub id: String,
    pub files: Vec<FileHash>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct FileHash {
    pub name: String,
    pub sha256: String,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct VadModel {
    /// Model id, or `energy` for the level-only fallback.
    pub id: String,
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct RuntimeInfo {
    /// ONNX Runtime crate version.
    pub ort: Option<String>,
    /// Execution provider, for example `cpu`.
    pub provider: Option<String>,
    pub threads: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct InputInfo {
    /// `s16le`.
    pub format: Option<String>,
    pub sample_rate: Option<u32>,
    pub channels: Option<u16>,
    /// Device label, if the browser gave one.
    pub device: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OutcomeState {
    /// Sent with a turn (`turn_id`).
    Sent,
    Cancelled,
    Discarded,
    /// The helper or the app failed, or the app quit while recording.
    Failed,
    /// A state a newer build wrote.
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Outcome {
    pub state: OutcomeState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    /// The Thread of the Turn (`sent`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread_id: Option<String>,
    /// The `seq` of the Turn's `TurnStarted` in the Session Log (`sent`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seq: Option<u64>,
    /// Why it failed (`failed`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default)]
    pub at_ms: Option<u64>,
}

impl Outcome {
    /// An outcome without a Turn.
    pub fn new(state: OutcomeState, at_ms: u64) -> Self {
        Self { state, turn_id: None, thread_id: None, seq: None, error: None, at_ms: Some(at_ms) }
    }
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct AudioInfo {
    pub bytes: Option<u64>,
    /// Set when retention deleted `audio.wav`.
    pub pruned_at_ms: Option<u64>,
}

/// A bundle read from disk. Files that are missing are empty here.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Bundle {
    pub meta: RecordingMeta,
    /// None if `audio.wav` is missing (pruned).
    pub audio: Option<Vec<f32>>,
    pub decisions: Vec<Decision>,
    pub actions: Vec<VoiceAction>,
    pub timeline: Option<String>,
}

fn not_found(e: &io::Error) -> bool {
    e.kind() == io::ErrorKind::NotFound
}

/// Writes a file through a temp file and a rename, so a reader never sees half a file.
fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let tmp = path.with_extension("tmp");
    {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    fs::rename(&tmp, path)
}

pub fn read_meta(dir: &Path) -> io::Result<RecordingMeta> {
    let text = fs::read_to_string(dir.join(RECORDING_FILE))?;
    serde_json::from_str(&text).map_err(io::Error::other)
}

pub fn write_meta(dir: &Path, meta: &RecordingMeta) -> io::Result<()> {
    let text = serde_json::to_string_pretty(meta).map_err(io::Error::other)?;
    write_atomic(&dir.join(RECORDING_FILE), text.as_bytes())
}

/// Reads JSON lines. Lines that do not parse are skipped (a newer build or a torn last line).
fn read_jsonl<T: for<'de> Deserialize<'de>>(path: &Path) -> io::Result<Vec<T>> {
    let f = match fs::File::open(path) {
        Ok(f) => f,
        Err(e) if not_found(&e) => return Ok(Vec::new()),
        Err(e) => return Err(e),
    };
    let mut out = Vec::new();
    for line in BufReader::new(f).lines() {
        let line = line?;
        if let Ok(v) = serde_json::from_str(&line) {
            out.push(v);
        }
    }
    Ok(out)
}

fn write_jsonl<T: Serialize>(path: &Path, items: &[T]) -> io::Result<()> {
    let mut text = String::new();
    for it in items {
        text.push_str(&serde_json::to_string(it).map_err(io::Error::other)?);
        text.push('\n');
    }
    write_atomic(path, text.as_bytes())
}

pub fn read_decisions(dir: &Path) -> io::Result<Vec<Decision>> {
    read_jsonl(&dir.join(DECISIONS_FILE))
}

pub fn write_decisions(dir: &Path, decisions: &[Decision]) -> io::Result<()> {
    write_jsonl(&dir.join(DECISIONS_FILE), decisions)
}

/// Appends decisions to `decisions.jsonl` while a recording runs.
pub fn append_decisions(dir: &Path, decisions: &[Decision]) -> io::Result<()> {
    let mut f = fs::OpenOptions::new().create(true).append(true).open(dir.join(DECISIONS_FILE))?;
    let mut text = String::new();
    for d in decisions {
        text.push_str(&d.to_line());
        text.push('\n');
    }
    f.write_all(text.as_bytes())
}

pub fn read_actions(dir: &Path) -> io::Result<Vec<VoiceAction>> {
    read_jsonl(&dir.join(ACTIONS_FILE))
}

pub fn write_actions(dir: &Path, actions: &[VoiceAction]) -> io::Result<()> {
    write_jsonl(&dir.join(ACTIONS_FILE), actions)
}

pub fn read_timeline(dir: &Path) -> io::Result<Option<String>> {
    match fs::read_to_string(dir.join(TIMELINE_FILE)) {
        Ok(t) => Ok(Some(t)),
        Err(e) if not_found(&e) => Ok(None),
        Err(e) => Err(e),
    }
}

pub fn write_timeline(dir: &Path, markdown: &str) -> io::Result<()> {
    write_atomic(&dir.join(TIMELINE_FILE), markdown.as_bytes())
}

pub fn audio_path(dir: &Path) -> PathBuf {
    dir.join(AUDIO_FILE)
}

/// Reads `audio.wav`, or None if it is missing.
pub fn read_audio(dir: &Path) -> io::Result<Option<Vec<f32>>> {
    match audio::read_wav(&audio_path(dir)) {
        Ok(a) => Ok(Some(a)),
        Err(e) if not_found(&e) => Ok(None),
        Err(e) => Err(e),
    }
}

/// Reads a whole bundle. Only `recording.json` must exist.
pub fn read(dir: &Path) -> io::Result<Bundle> {
    Ok(Bundle { meta: read_meta(dir)?, audio: read_audio(dir)?, decisions: read_decisions(dir)?, actions: read_actions(dir)?, timeline: read_timeline(dir)? })
}

/// Writes a whole bundle (creates the folder). Audio is written only if given.
pub fn write(dir: &Path, b: &Bundle) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    if let Some(a) = &b.audio {
        audio::write_wav(&audio_path(dir), a)?;
    }
    write_decisions(dir, &b.decisions)?;
    write_actions(dir, &b.actions)?;
    if let Some(t) = &b.timeline {
        write_timeline(dir, t)?;
    }
    write_meta(dir, &b.meta)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::decision::CloseWhy;
    use crate::timeline::Target;

    fn sample() -> Bundle {
        Bundle {
            meta: RecordingMeta {
                v: RECORDING_VERSION,
                id: "rec-1".into(),
                session_id: Some("s-1".into()),
                surface: Some("chat".into()),
                started_at_ms: Some(1_700_000_000_000),
                models: ModelsInfo {
                    asr: Some(AsrModel { id: "asr@1".into(), files: vec![FileHash { name: "a.onnx".into(), sha256: "00".into() }] }),
                    vad: Some(VadModel { id: "energy".into(), sha256: None }),
                },
                hotwords: vec!["Login".into()],
                labels: vec![LabelRef { id: Some("r1".into()), label: "Login".into() }],
                clock: serde_json::json!({ "method": "output-timestamp", "start_frame": 16000 }),
                duration_ms: Some(2000),
                outcome: Some(Outcome { turn_id: Some("t-1".into()), seq: Some(7), ..Outcome::new(OutcomeState::Sent, 5) }),
                audio: AudioInfo { bytes: Some(64_044), pruned_at_ms: None },
                ..Default::default()
            },
            audio: Some(vec![0.0, 0.5, -0.5, 0.25]),
            decisions: vec![
                Decision::Close { utt: 1, t: 10, why: CloseWhy::Stop, speech_end: None, silence_ms: 0, cut: 10, cut_window: None },
                Decision::Error { t: 11, msg: "x".into() },
            ],
            actions: vec![VoiceAction {
                t_ms: 5.5,
                kind: "el.select".into(),
                target: Target { id: "r1".into(), label: "Login".into(), kind: "rect".into() },
                ..Default::default()
            }],
            timeline: Some("[00:00.0] \"hi\"".into()),
        }
    }

    #[test]
    fn round_trip() {
        let dir = tempfile::tempdir().expect("tempdir");
        let d = dir.path().join("voice/rec-1");
        let b = sample();
        write(&d, &b).expect("write");
        assert_eq!(read(&d).expect("read"), b);
        append_decisions(&d, &[Decision::Error { t: 12, msg: "y".into() }]).expect("append");
        assert_eq!(read_decisions(&d).expect("read").len(), 3);
    }

    #[test]
    fn reads_an_old_minimal_recording() {
        let dir = tempfile::tempdir().expect("tempdir");
        fs::write(dir.path().join(RECORDING_FILE), r#"{"id":"rec-old","outcome":{"state":"archived_later"}}"#).expect("write");
        // A torn last line and a newer decision kind must not break reading.
        fs::write(dir.path().join(DECISIONS_FILE), "{\"k\":\"error\",\"t\":1,\"msg\":\"a\"}\n{\"k\":\"new_kind\",\"t\":2}\n{\"k\":\"err").expect("write");
        let b = read(dir.path()).expect("read");
        assert_eq!(b.meta.id, "rec-old");
        assert_eq!(b.meta.v, 0);
        assert!(b.meta.words.is_empty());
        assert_eq!(b.meta.settings, PipelineConfig::default());
        assert_eq!(b.meta.outcome.map(|o| o.state), Some(OutcomeState::Unknown));
        assert_eq!(b.audio, None);
        assert_eq!(b.decisions, vec![Decision::Error { t: 1, msg: "a".into() }, Decision::Unknown]);
        assert!(b.actions.is_empty());
        assert_eq!(b.timeline, None);
    }
}
