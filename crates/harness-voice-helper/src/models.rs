//! The ONNX models: Parakeet TDT v3 (speech to text) and Silero VAD v5, on one ONNX Runtime
//! environment, CPU only. They implement the `Asr` and `Vad` traits of `harness-voice`.

use anyhow::{Context, Result, anyhow};
use harness_voice::bundle::{AsrModel, FileHash, ModelsInfo, RuntimeInfo, VadModel};
use harness_voice::models::{ASR_FILES, MODEL_ID, VAD_FILE, VAD_ID};
use harness_voice::{Asr, AsrError, EnergyVad, Transcript, Vad, Word};
use parakeet_rs::ort::environment::Environment;
use parakeet_rs::ort::session::Session;
use parakeet_rs::ort::value::Tensor;
use parakeet_rs::{ExecutionConfig, ParakeetTDT, TimestampMode, Transcriber};
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::Mutex;

/// The ONNX Runtime crate version (pinned by parakeet-rs 0.5.0).
pub const ORT_VERSION: &str = "2.0.0-rc.15";
pub const DEFAULT_THREADS: usize = 4;

const SR: u32 = 16_000;

/// What was loaded, for the `ready` line and `recording.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LoadedInfo {
    /// ASR model id (`MODEL_ID` in the planned layout, else the folder name).
    pub asr: String,
    /// VAD model id, or `energy` if the Silero model is missing.
    pub vad: String,
    pub provider: String,
    pub threads: u32,
    pub ort: String,
}

impl LoadedInfo {
    /// Model info for `recording.json`. The sha256 values are the pins (the core checks them on
    /// download); in another layout they are left out.
    pub fn models(&self) -> ModelsInfo {
        let pinned = self.asr == MODEL_ID;
        ModelsInfo {
            asr: Some(AsrModel {
                id: self.asr.clone(),
                files: if pinned { ASR_FILES.iter().map(|f| FileHash { name: f.name.into(), sha256: f.sha256.into() }).collect() } else { vec![] },
            }),
            vad: Some(VadModel { id: self.vad.clone(), sha256: (self.vad == VAD_ID).then(|| VAD_FILE.sha256.to_string()) }),
        }
    }

    pub fn runtime(&self) -> RuntimeInfo {
        RuntimeInfo { ort: Some(self.ort.clone()), provider: Some(self.provider.clone()), threads: Some(self.threads) }
    }
}

/// Where the model files are. Accepts the planned layout (`<dir>/<MODEL_ID>/`,
/// `<dir>/<VAD_ID>/silero_vad.onnx`) and the spike layout (`<dir>/tdt-v3-int8/`,
/// `<dir>/silero_vad.onnx`).
#[derive(Debug, Clone, PartialEq)]
pub struct ModelPaths {
    pub asr_dir: PathBuf,
    pub asr_id: String,
    /// None: no Silero model, use the energy VAD.
    pub vad: Option<(PathBuf, String)>,
}

pub fn resolve(dir: &Path) -> Result<ModelPaths> {
    let has_vocab = |d: &Path| d.join("vocab.txt").is_file();
    let (asr_dir, asr_id) = [dir.join(MODEL_ID), dir.join("tdt-v3-int8"), dir.to_path_buf()]
        .into_iter()
        .find(|d| has_vocab(d))
        .map(|d| {
            let id = if d.ends_with(MODEL_ID) { MODEL_ID.to_string() } else { d.file_name().map_or("tdt".into(), |n| n.to_string_lossy().into_owned()) };
            (d, id)
        })
        .with_context(|| format!("no Parakeet TDT model (vocab.txt) in {} or {}/{{{MODEL_ID},tdt-v3-int8}}", dir.display(), dir.display()))?;
    let vad = [
        (dir.join(VAD_ID).join(VAD_FILE.name), VAD_ID.to_string()),
        (dir.join(VAD_FILE.name), "silero-vad".to_string()),
        (asr_dir.join(VAD_FILE.name), "silero-vad".to_string()),
    ]
    .into_iter()
    .find(|(p, _)| p.is_file());
    Ok(ModelPaths { asr_dir, asr_id, vad })
}

/// Parakeet TDT with the hotwords last set on it.
pub struct Tdt {
    model: ParakeetTDT,
    hotwords: Vec<String>,
    alpha: f32,
}

impl Tdt {
    /// Sets hotwords only when they change (building the trie costs a little).
    fn set_hotwords(&mut self, words: &[String], alpha: f32) {
        if words == self.hotwords.as_slice() && (alpha == self.alpha || words.is_empty()) {
            return;
        }
        let refs: Vec<&str> = words.iter().map(String::as_str).collect();
        self.model.set_hotwords(&refs, alpha);
        self.hotwords = words.to_vec();
        self.alpha = alpha;
    }

    fn decode(&mut self, audio: &[f32]) -> Result<Transcript> {
        let mut buf = audio.to_vec();
        // Very short input makes the encoder produce no frames: pad with silence to 0.5 s.
        let min = SR as usize / 2;
        if buf.len() < min {
            buf.resize(min, 0.0);
        }
        let r = self.model.transcribe_samples(buf, SR, 1, Some(TimestampMode::Words)).map_err(|e| anyhow!("tdt: {e}"))?;
        let mut words: Vec<Word> = Vec::with_capacity(r.tokens.len());
        for t in &r.tokens {
            let w = t.text.trim();
            if w.is_empty() {
                continue;
            }
            // The crate gives "." and "," as own words: glue them to the word before and keep
            // that word's times (punctuation times cover the pause after it).
            if let Some(prev) = words.last_mut()
                && w.chars().all(|c| c.is_ascii_punctuation())
            {
                prev.w.push_str(w);
                continue;
            }
            words.push(Word { w: w.to_string(), start_ms: (f64::from(t.start) * 1000.0).round(), end_ms: (f64::from(t.end) * 1000.0).round() });
        }
        Ok(Transcript { text: r.text.trim().to_string(), words })
    }
}

/// The speech model as an `Asr`. Several recordings share one model; each keeps its own hotwords
/// and sets them before each decode.
pub struct TdtAsr {
    model: Rc<RefCell<Tdt>>,
    hotwords: Vec<String>,
    alpha: f32,
}

impl Asr for TdtAsr {
    fn transcribe(&mut self, samples: &[f32]) -> Result<Transcript, AsrError> {
        let mut m = self.model.borrow_mut();
        m.set_hotwords(&self.hotwords, self.alpha);
        Ok(m.decode(samples)?)
    }
    fn set_hotwords(&mut self, words: &[String], alpha: f32) {
        self.hotwords = words.to_vec();
        self.alpha = alpha;
    }
}

const VAD_FRAME: usize = 512;
const VAD_CTX: usize = 64;

/// Silero VAD v5 for one stream. The session is shared; the state is per stream.
pub struct SileroVad {
    session: Rc<RefCell<Session>>,
    state: Vec<f32>,
    ctx: Vec<f32>,
    /// Set after a model error: the rest of the stream uses the energy VAD.
    failed: bool,
    error: Option<String>,
}

impl SileroVad {
    fn new(session: Rc<RefCell<Session>>) -> Self {
        Self { session, state: vec![0.0; 2 * 128], ctx: vec![0.0; VAD_CTX], failed: false, error: None }
    }

    /// v5: input [1, 64 context + 512], state [2, 1, 128], sr scalar -> output [1, 1], stateN.
    fn run(&mut self, frame: &[f32]) -> Result<f32> {
        let mut x = Vec::with_capacity(VAD_CTX + frame.len());
        x.extend_from_slice(&self.ctx);
        x.extend_from_slice(frame);
        let mut sess = self.session.borrow_mut();
        let out = sess.run(parakeet_rs::ort::inputs![
            "input" => Tensor::from_array(([1usize, x.len()], x))?,
            "state" => Tensor::from_array(([2usize, 1, 128], self.state.clone()))?,
            "sr" => Tensor::from_array(((), vec![i64::from(SR)]))?,
        ])?;
        let (_, p) = out["output"].try_extract_tensor::<f32>()?;
        let prob = *p.first().context("silero: empty output")?;
        let (_, st) = out["stateN"].try_extract_tensor::<f32>()?;
        anyhow::ensure!(st.len() == self.state.len(), "silero: state has {} values", st.len());
        self.state.copy_from_slice(st);
        self.ctx.copy_from_slice(&frame[frame.len() - VAD_CTX..]);
        Ok(prob)
    }
}

impl Vad for SileroVad {
    fn frame_len(&self) -> usize {
        VAD_FRAME
    }
    fn prob(&mut self, frame: &[f32]) -> f32 {
        if self.failed {
            return EnergyVad::level_prob(frame);
        }
        match self.run(frame) {
            Ok(p) => p,
            Err(e) => {
                eprintln!("harness-voice: silero error, using the energy VAD: {e:#}");
                self.failed = true;
                self.error = Some(format!("silero failed, energy VAD from here: {e:#}"));
                EnergyVad::level_prob(frame)
            }
        }
    }
    fn reset(&mut self) {
        self.state.fill(0.0);
        self.ctx.fill(0.0);
        self.failed = false;
    }
    fn take_error(&mut self) -> Option<String> {
        self.error.take()
    }
}

/// Silero or the energy fallback.
pub enum AnyVad {
    Silero(SileroVad),
    Energy(EnergyVad),
}

impl Vad for AnyVad {
    fn frame_len(&self) -> usize {
        match self {
            AnyVad::Silero(v) => v.frame_len(),
            AnyVad::Energy(v) => v.frame_len(),
        }
    }
    fn prob(&mut self, frame: &[f32]) -> f32 {
        match self {
            AnyVad::Silero(v) => v.prob(frame),
            AnyVad::Energy(v) => v.prob(frame),
        }
    }
    fn reset(&mut self) {
        match self {
            AnyVad::Silero(v) => v.reset(),
            AnyVad::Energy(v) => v.reset(),
        }
    }
    fn take_error(&mut self) -> Option<String> {
        match self {
            AnyVad::Silero(v) => v.take_error(),
            AnyVad::Energy(v) => v.take_error(),
        }
    }
}

/// The loaded models.
pub struct Models {
    tdt: Rc<RefCell<Tdt>>,
    silero: Option<Rc<RefCell<Session>>>,
    pub info: LoadedInfo,
}

impl Models {
    pub fn load(dir: &Path, threads: usize) -> Result<Self> {
        let paths = resolve(dir)?;
        let base = ExecutionConfig::new().with_environment(environment()?);
        let threads = threads.max(1);
        let tdt = ParakeetTDT::from_pretrained_with_joint_config(
            &paths.asr_dir,
            Some(base.clone().with_intra_threads(threads)),
            Some(base.clone().with_intra_threads(1)),
        )
        .map_err(|e| anyhow!("load TDT from {}: {e}", paths.asr_dir.display()))?;
        let (silero, vad_id) = match &paths.vad {
            Some((path, id)) => {
                let session = base.clone().with_intra_threads(1).build_session(path).map_err(|e| anyhow!("load Silero VAD from {}: {e}", path.display()))?;
                let session = Rc::new(RefCell::new(session));
                // Smoke test on silence, so a broken file fails at load, not mid-recording.
                let mut v = SileroVad::new(session.clone());
                v.run(&[0.0; VAD_FRAME]).context("Silero VAD test run")?;
                (Some(session), id.clone())
            }
            None => (None, "energy".to_string()),
        };
        Ok(Self {
            tdt: Rc::new(RefCell::new(Tdt { model: tdt, hotwords: vec![], alpha: 0.0 })),
            silero,
            info: LoadedInfo { asr: paths.asr_id, vad: vad_id, provider: "cpu".into(), threads: threads as u32, ort: ORT_VERSION.into() },
        })
    }

    pub fn asr(&self) -> TdtAsr {
        TdtAsr { model: self.tdt.clone(), hotwords: vec![], alpha: 0.0 }
    }

    /// A VAD for one recording. `energy` forces the energy VAD (to replay a bundle that used it).
    pub fn vad(&self, energy: bool) -> AnyVad {
        match &self.silero {
            Some(s) if !energy => AnyVad::Silero(SileroVad::new(s.clone())),
            _ => AnyVad::Energy(EnergyVad),
        }
    }

    /// Transcribes a whole file at once, with hotwords.
    pub fn transcribe(&self, audio: &[f32], hotwords: &[String], alpha: f32) -> Result<Transcript> {
        let mut m = self.tdt.borrow_mut();
        m.set_hotwords(hotwords, alpha);
        m.decode(audio)
    }
}

/// The one ONNX Runtime environment of the process. ONNX Runtime allows only one, ever: a second
/// `build` fails even after the first was dropped. So it is made once and kept.
fn environment() -> Result<Environment> {
    static ENV: Mutex<Option<Environment>> = Mutex::new(None);
    let mut env = ENV.lock().map_err(|_| anyhow!("ONNX Runtime environment lock"))?;
    if let Some(e) = env.as_ref() {
        return Ok(e.clone());
    }
    let e = parakeet_rs::ort::init().build().context("ONNX Runtime environment")?;
    *env = Some(e.clone());
    Ok(e)
}

/// The models dir: `--models`, else `HARNESS_VOICE_MODELS`.
pub fn models_dir(flag: Option<PathBuf>) -> Result<PathBuf> {
    flag.or_else(|| std::env::var_os("HARNESS_VOICE_MODELS").filter(|v| !v.is_empty()).map(PathBuf::from))
        .context("no models dir: pass --models <dir> or set HARNESS_VOICE_MODELS")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_both_layouts() {
        let dir = tempfile::tempdir().expect("tempdir");
        let d = dir.path();
        assert!(resolve(d).is_err());
        // Spike layout.
        std::fs::create_dir_all(d.join("tdt-v3-int8")).expect("mkdir");
        std::fs::write(d.join("tdt-v3-int8/vocab.txt"), "x").expect("write");
        std::fs::write(d.join("silero_vad.onnx"), "x").expect("write");
        let p = resolve(d).expect("spike layout");
        assert_eq!((p.asr_id.as_str(), p.vad.as_ref().map(|v| v.1.as_str())), ("tdt-v3-int8", Some("silero-vad")));
        // Planned layout wins.
        std::fs::create_dir_all(d.join(MODEL_ID)).expect("mkdir");
        std::fs::write(d.join(MODEL_ID).join("vocab.txt"), "x").expect("write");
        std::fs::create_dir_all(d.join(VAD_ID)).expect("mkdir");
        std::fs::write(d.join(VAD_ID).join(VAD_FILE.name), "x").expect("write");
        let p = resolve(d).expect("planned layout");
        assert_eq!(p.asr_id, MODEL_ID);
        assert_eq!(p.vad.map(|v| v.1), Some(VAD_ID.to_string()));
    }
}
