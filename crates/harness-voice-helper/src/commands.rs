//! The modes besides `serve`: `transcribe`, `replay` and `bundle`.

use crate::models::{DEFAULT_THREADS, Models};
use crate::protocol::Backend;
use anyhow::{Context, Result};
use harness_voice::bundle::{self, AudioInfo, Bundle, InputInfo, RECORDING_VERSION, RecordingMeta};
use harness_voice::models::LoadedInfo;
use harness_voice::replay::{self, Diff, Settings};
use harness_voice::timeline::{LabelRef, VoiceAction};
use harness_voice::{PipelineConfig, audio, lang};
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::time::Instant;

/// The real models for `serve`. Loads on the first `load` or `start` request.
pub struct ModelBackend {
    dir: Option<PathBuf>,
    threads: usize,
    models: Option<Models>,
}

impl ModelBackend {
    pub fn new(dir: Option<PathBuf>, threads: usize) -> Self {
        Self { dir, threads, models: None }
    }
}

impl Backend for ModelBackend {
    type Vad = crate::models::AnyVad;
    type Asr = crate::models::TdtAsr;

    fn load(&mut self) -> Result<LoadedInfo> {
        let dir = crate::models::models_dir(self.dir.clone())?;
        let m = Models::load(&dir, self.threads)?;
        let info = m.info.clone();
        self.models = Some(m);
        Ok(info)
    }

    fn parts(&mut self) -> Result<(Self::Vad, Self::Asr)> {
        let m = self.models.as_ref().context("models not loaded")?;
        Ok((m.vad(false), m.asr()))
    }
}

/// `transcribe <wav>`: the whole file in one decode. Returns a readable report.
pub fn transcribe(wav: &Path, models_dir: &Path, threads: usize, hotwords: &[String]) -> Result<String> {
    let samples = audio::read_wav(wav).with_context(|| format!("read {}", wav.display()))?;
    let m = Models::load(models_dir, threads)?;
    let started = Instant::now();
    let tr = m.transcribe(&samples, hotwords, PipelineConfig::default().hotword_alpha)?;
    let decode_ms = started.elapsed().as_millis();
    let mut s = String::new();
    let _ = writeln!(
        s,
        "file:   {} ({:.2} s){}",
        wav.display(),
        samples.len() as f64 / 16_000.0,
        if hotwords.is_empty() { String::new() } else { format!(" hotwords={hotwords:?}") }
    );
    let _ = writeln!(s, "text:   {}", tr.text);
    for seg in lang::segments(&tr.text) {
        let _ = writeln!(s, "  lang: [{}{}] {}", seg.code.as_deref().unwrap_or("-"), if seg.reliable { "" } else { "?" }, seg.text);
    }
    let words: Vec<String> = tr.words.iter().map(|w| format!("{}@{:.2}-{:.2}", w.w, w.start_ms / 1000.0, w.end_ms / 1000.0)).collect();
    let _ = writeln!(s, "words:  {}", words.join(" "));
    let _ = writeln!(s, "decode: {decode_ms} ms ({:?})", m.info);
    Ok(s)
}

/// The text of a transcript only, for tests.
pub fn transcribe_text(samples: &[f32], m: &Models, hotwords: &[String]) -> Result<String> {
    Ok(m.transcribe(samples, hotwords, PipelineConfig::default().hotword_alpha)?.text)
}

/// `replay <bundle>`: runs the bundle's audio again and compares. Threads default to the
/// recorded ones, so the numbers match.
pub fn replay(dir: &Path, settings: Settings, models_dir: &Path, threads: Option<usize>) -> Result<Diff> {
    let b = bundle::read(dir).with_context(|| format!("read bundle {}", dir.display()))?;
    let threads = threads.or(b.meta.runtime.threads.map(|t| t as usize)).unwrap_or(DEFAULT_THREADS);
    let m = Models::load(models_dir, threads)?;
    replay_with(&b, settings, &m)
}

/// Replays a bundle with loaded models. A bundle recorded with the energy VAD is replayed with it.
pub fn replay_with(b: &Bundle, settings: Settings, m: &Models) -> Result<Diff> {
    let energy = b.meta.models.vad.as_ref().is_some_and(|v| v.id == "energy");
    let out = replay::run_bundle(m.vad(energy), m.asr(), b, settings).map_err(anyhow::Error::msg)?;
    Ok(replay::diff(&b.decisions, b.timeline.as_deref().unwrap_or(""), &out))
}

/// `bundle <wav> <out-dir>`: makes a Voice Bundle from a WAV file, as if it had been recorded
/// (for fixtures and for trying settings). `actions` is an `actions.jsonl` file.
pub fn make_bundle(wav: &Path, out: &Path, actions: Option<&Path>, labels: &[LabelRef], m: &Models) -> Result<()> {
    let samples = audio::read_wav(wav).with_context(|| format!("read {}", wav.display()))?;
    let actions: Vec<VoiceAction> = match actions {
        Some(p) => std::fs::read_to_string(p)
            .with_context(|| format!("read {}", p.display()))?
            .lines()
            .filter(|l| !l.trim().is_empty())
            .map(|l| serde_json::from_str(l).with_context(|| format!("bad action line: {l}")))
            .collect::<Result<_>>()?,
        None => vec![],
    };
    let cfg = PipelineConfig::default();
    let hotwords: Vec<String> = labels.iter().map(|l| l.label.clone()).collect();
    let energy = m.info.vad == "energy";
    let run = replay::run(m.vad(energy), m.asr(), &samples, &cfg, replay::Vocab { hotwords: &hotwords, labels, words: &[] }, &actions);
    let id = out.file_name().map_or("rec".into(), |n| n.to_string_lossy().into_owned());
    let meta = RecordingMeta {
        v: RECORDING_VERSION,
        id,
        surface: Some("fixture".into()),
        helper: Some(env!("CARGO_PKG_VERSION").into()),
        models: m.info.models(),
        runtime: m.info.runtime(),
        settings: cfg,
        hotwords,
        labels: labels.to_vec(),
        input: InputInfo { format: Some("s16le".into()), sample_rate: Some(audio::SAMPLE_RATE), channels: Some(1), device: Some("file".into()) },
        duration_ms: Some(audio::samples_to_ms(samples.len())),
        audio: AudioInfo { bytes: Some(44 + 2 * samples.len() as u64), pruned_at_ms: None },
        ..Default::default()
    };
    let b = Bundle { meta, audio: Some(samples), decisions: run.decisions, actions, timeline: Some(run.timeline_md) };
    bundle::write(out, &b).with_context(|| format!("write bundle {}", out.display()))
}
