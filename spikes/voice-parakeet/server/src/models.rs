//! Model loading: one ONNX Runtime environment shared by TDT, EOU and Silero VAD.

use crate::audio::{SR, samples_to_ms};
use anyhow::{Context, Result, anyhow};
use ndarray::{Array2, Array3, arr0};
use parakeet_rs::ort::session::Session;
use parakeet_rs::ort::value::Value;
use parakeet_rs::{ExecutionConfig, ParakeetEOUHandle, ParakeetTDT, TimestampMode, Transcriber};
use serde::Serialize;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Instant;

pub const TDT_NAME: &str = "parakeet-tdt-0.6b-v3";

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Word {
    pub w: String,
    pub start_ms: f64,
    pub end_ms: f64,
}

pub struct Decoded {
    pub text: String,
    /// Word times relative to the start of the decoded slice.
    pub words: Vec<Word>,
    pub decode_ms: f64,
    pub audio_ms: f64,
}

impl Decoded {
    pub fn rtf(&self) -> f64 {
        if self.audio_ms > 0.0 { self.decode_ms / self.audio_ms } else { 0.0 }
    }
    /// Words shifted to absolute audio ms. TDT tends to place the first token at frame 0
    /// of the slice (inside the pre-roll), so starts are clamped to `speech_ms` (VAD start).
    /// Words in absolute ms. TDT puts the first word after a pause ~300 ms too early (even on
    /// whole files), so starts are clamped to the measured speech onset.
    pub fn words_at(&self, offset_ms: f64, speech_ms: f64) -> Vec<Word> {
        let floor = speech_ms.round();
        self.words
            .iter()
            .map(|w| {
                let end = (offset_ms + w.end_ms).round();
                let start = (offset_ms + w.start_ms).round().max(floor.min(end));
                Word { w: w.w.clone(), start_ms: start, end_ms: end }
            })
            .collect()
    }
}

pub struct Tdt {
    model: ParakeetTDT,
    hotwords: Vec<String>,
    alpha: f32,
}

impl Tdt {
    /// Set hotwords only when they change (building the trie costs a little).
    pub fn set_hotwords(&mut self, words: &[String], alpha: f32) {
        if words == self.hotwords.as_slice() && (alpha == self.alpha || words.is_empty()) {
            return;
        }
        let refs: Vec<&str> = words.iter().map(String::as_str).collect();
        self.model.set_hotwords(&refs, alpha);
        self.hotwords = words.to_vec();
        self.alpha = alpha;
    }

    pub fn decode(&mut self, audio: &[f32]) -> Result<Decoded> {
        let audio_ms = samples_to_ms(audio.len());
        let mut buf = audio.to_vec();
        // Very short input makes the encoder produce no frames: pad with silence.
        let min = SR as usize / 2;
        if buf.len() < min {
            buf.resize(min, 0.0);
        }
        let t = Instant::now();
        let r = self.model.transcribe_samples(buf, SR, 1, Some(TimestampMode::Words)).map_err(|e| anyhow!("tdt: {e}"))?;
        let decode_ms = t.elapsed().as_secs_f64() * 1000.0;
        let mut words: Vec<Word> = Vec::with_capacity(r.tokens.len());
        for t in &r.tokens {
            let w = t.text.trim();
            if w.is_empty() {
                continue;
            }
            // The crate emits ".", "," as own words: glue them to the previous word and keep
            // that word's times (punctuation times cover the following pause).
            if let Some(prev) = words.last_mut()
                && w.chars().all(|c| c.is_ascii_punctuation())
            {
                prev.w.push_str(w);
                continue;
            }
            words.push(Word { w: w.to_string(), start_ms: (t.start as f64 * 1000.0).round(), end_ms: (t.end as f64 * 1000.0).round() });
        }
        Ok(Decoded { text: r.text.trim().to_string(), words, decode_ms: decode_ms.round(), audio_ms: audio_ms.round() })
    }
}

/// Silero VAD v5 session, shared. Per-stream state lives in [`Vad`].
pub struct Silero {
    session: Mutex<Session>,
}

pub enum VadKind {
    Silero(Arc<Silero>),
    Energy,
}

pub struct Models {
    pub tdt: Mutex<Tdt>,
    pub eou: Option<ParakeetEOUHandle>,
    pub silero: Option<Arc<Silero>>,
    pub provider: &'static str,
    pub load_ms: serde_json::Value,
}

#[derive(Clone, Copy)]
pub struct LoadOpts {
    pub coreml: bool,
    pub eou: bool,
    pub vad: bool,
}

fn ms_since(t: Instant) -> f64 {
    (t.elapsed().as_secs_f64() * 1000.0).round()
}

impl Models {
    pub fn load(models_dir: &Path, o: LoadOpts) -> Result<Self> {
        let env = parakeet_rs::ort::init().build().context("ort environment")?;
        let base = ExecutionConfig::new().with_environment(env);
        let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).min(8);

        // TDT
        let t = Instant::now();
        let tdt_dir = models_dir.join("tdt-v3-int8");
        let enc_cfg = base.clone().with_intra_threads(threads);
        let joint_cfg = base.clone().with_intra_threads(1);
        let provider = if o.coreml { "coreml" } else { "cpu" };
        #[cfg(feature = "coreml")]
        let enc_cfg = if o.coreml {
            enc_cfg.with_execution_provider(parakeet_rs::ExecutionProvider::CoreML).with_coreml_cache_dir(models_dir.join("coreml-cache"))
        } else {
            enc_cfg
        };
        #[cfg(not(feature = "coreml"))]
        if o.coreml {
            anyhow::bail!("built without the `coreml` feature");
        }
        let tdt = ParakeetTDT::from_pretrained_with_joint_config(&tdt_dir, Some(enc_cfg), Some(joint_cfg))
            .map_err(|e| anyhow!("load TDT from {}: {e}", tdt_dir.display()))?;
        let tdt_ms = ms_since(t);
        eprintln!("[load] tdt {} ({provider}, {threads} threads) in {tdt_ms} ms", tdt_dir.display());

        // EOU (optional)
        let mut eou_ms = serde_json::Value::Null;
        let eou = if o.eou {
            let t = Instant::now();
            let dir = models_dir.join("eou-120m");
            match ParakeetEOUHandle::from_pretrained(&dir, Some(base.clone().with_intra_threads(2))) {
                Ok(h) => {
                    eou_ms = ms_since(t).into();
                    eprintln!("[load] eou {} in {eou_ms} ms", dir.display());
                    Some(h)
                }
                Err(e) => {
                    eprintln!("[load] eou failed: {e}");
                    None
                }
            }
        } else {
            None
        };

        // Silero VAD (optional, energy fallback)
        let mut vad_ms = serde_json::Value::Null;
        let silero = if o.vad {
            let t = Instant::now();
            match Silero::load(&models_dir.join("silero_vad.onnx"), &base) {
                Ok(s) => {
                    vad_ms = ms_since(t).into();
                    eprintln!("[load] silero vad in {vad_ms} ms");
                    Some(Arc::new(s))
                }
                Err(e) => {
                    eprintln!("[load] silero failed, using energy VAD: {e:#}");
                    None
                }
            }
        } else {
            None
        };

        Ok(Self {
            tdt: Mutex::new(Tdt { model: tdt, hotwords: vec![], alpha: 0.0 }),
            eou,
            silero,
            provider,
            load_ms: serde_json::json!({ "tdt": tdt_ms, "eou": eou_ms, "vad": vad_ms }),
        })
    }

    pub fn vad_name(&self) -> &'static str {
        if self.silero.is_some() { "silero" } else { "energy" }
    }

    pub fn vad(&self) -> Vad {
        Vad::new(match &self.silero {
            Some(s) => VadKind::Silero(s.clone()),
            None => VadKind::Energy,
        })
    }

    pub fn info(&self) -> serde_json::Value {
        serde_json::json!({
            "tdt": TDT_NAME,
            "provider": self.provider,
            "eou": self.eou.is_some(),
            "vad": self.vad_name(),
            "loadMs": self.load_ms,
        })
    }
}

impl Silero {
    fn load(path: &Path, base: &ExecutionConfig) -> Result<Self> {
        let session = base.clone().with_intra_threads(1).build_session(path).map_err(|e| anyhow!("{e}"))?;
        let ins: Vec<String> = session.inputs().iter().map(|i| format!("{}: {}", i.name(), i.dtype())).collect();
        let outs: Vec<String> = session.outputs().iter().map(|i| format!("{}: {}", i.name(), i.dtype())).collect();
        eprintln!("[load] silero inputs [{}] outputs [{}]", ins.join(", "), outs.join(", "));
        let s = Self { session: Mutex::new(session) };
        // Smoke test with silence.
        let mut v = Vad::new(VadKind::Energy);
        let p = s.run(&mut v, &[0.0; VAD_FRAME])?;
        eprintln!("[load] silero test prob on silence = {p:.3}");
        Ok(s)
    }

    /// v5 interface: input [1, 64 context + 512], state [2,1,128], sr scalar → output [1,1], stateN.
    fn run(&self, v: &mut Vad, frame: &[f32]) -> Result<f32> {
        let mut x = Vec::with_capacity(VAD_CTX + frame.len());
        x.extend_from_slice(&v.ctx);
        x.extend_from_slice(frame);
        let input = Array2::from_shape_vec((1, x.len()), x)?;
        let mut sess = self.session.lock().map_err(|_| anyhow!("silero lock"))?;
        let out = sess.run(parakeet_rs::ort::inputs![
            "input" => Value::from_array(input)?,
            "state" => Value::from_array(v.state.clone())?,
            "sr" => Value::from_array(arr0(SR as i64))?,
        ])?;
        let (_, p) = out["output"].try_extract_tensor::<f32>()?;
        let prob = p[0];
        let (shape, st) = out["stateN"].try_extract_tensor::<f32>()?;
        let dims: Vec<usize> = shape.iter().map(|&d| d as usize).collect();
        v.state = Array3::from_shape_vec((dims[0], dims[1], dims[2]), st.to_vec())?;
        v.ctx.copy_from_slice(&frame[frame.len() - VAD_CTX..]);
        Ok(prob)
    }
}

pub const VAD_FRAME: usize = 512;
const VAD_CTX: usize = 64;

/// Per-stream VAD state.
pub struct Vad {
    kind: VadKind,
    state: Array3<f32>,
    ctx: Vec<f32>,
    pub total_ms: f64,
    pub frames: u64,
}

impl Vad {
    fn new(kind: VadKind) -> Self {
        Self { kind, state: Array3::zeros((2, 1, 128)), ctx: vec![0.0; VAD_CTX], total_ms: 0.0, frames: 0 }
    }

    /// Speech probability for one 512-sample frame.
    pub fn prob(&mut self, frame: &[f32]) -> f32 {
        let t = Instant::now();
        let p = match &self.kind {
            VadKind::Silero(s) => {
                let s = s.clone();
                match s.run(self, frame) {
                    Ok(p) => p,
                    Err(e) => {
                        eprintln!("[vad] silero error, switching to energy: {e:#}");
                        self.kind = VadKind::Energy;
                        energy_prob(frame)
                    }
                }
            }
            VadKind::Energy => energy_prob(frame),
        };
        self.total_ms += t.elapsed().as_secs_f64() * 1000.0;
        self.frames += 1;
        p
    }
}

/// RMS energy mapped to a 0..1 "probability": -50 dBFS → 0, -35 dBFS → 1.
fn energy_prob(frame: &[f32]) -> f32 {
    let rms = (frame.iter().map(|s| s * s).sum::<f32>() / frame.len() as f32).sqrt();
    let db = 20.0 * rms.max(1e-9).log10();
    ((db + 50.0) / 15.0).clamp(0.0, 1.0)
}
