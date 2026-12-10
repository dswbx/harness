//! The two model interfaces. The helper implements them with ONNX models (Silero VAD, Parakeet
//! TDT). Tests use [`EnergyVad`] and a fake speech model.

use std::error::Error;

/// Error type of [`Asr::transcribe`]. `anyhow::Error` converts into it with `.into()`.
pub type AsrError = Box<dyn Error + Send + Sync>;

/// Voice activity detection: the speech probability of one frame.
pub trait Vad {
    /// Samples per frame (Silero v5 at 16 kHz: 512 = 32 ms).
    fn frame_len(&self) -> usize;
    /// Speech probability (0..1) of one frame of exactly `frame_len()` samples.
    fn prob(&mut self, frame: &[f32]) -> f32;
    /// Clears the stream state, for a new recording.
    fn reset(&mut self);
    /// An error since the last call, if the model failed and fell back to something else. The
    /// driver turns it into an error decision.
    fn take_error(&mut self) -> Option<String> {
        None
    }
}

/// One word of a transcript. Times are ms from the start of the decoded samples.
#[derive(Debug, Clone, PartialEq)]
pub struct Word {
    pub w: String,
    pub start_ms: f64,
    pub end_ms: f64,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Transcript {
    pub text: String,
    pub words: Vec<Word>,
}

/// Speech to text.
pub trait Asr {
    /// Transcribes 16 kHz mono samples.
    fn transcribe(&mut self, samples: &[f32]) -> Result<Transcript, AsrError>;
    /// Words to prefer (labels on screen). An empty list turns the boost off.
    fn set_hotwords(&mut self, words: &[String], alpha: f32);
}

impl<T: Vad + ?Sized> Vad for &mut T {
    fn frame_len(&self) -> usize {
        (**self).frame_len()
    }
    fn prob(&mut self, frame: &[f32]) -> f32 {
        (**self).prob(frame)
    }
    fn reset(&mut self) {
        (**self).reset();
    }
    fn take_error(&mut self) -> Option<String> {
        (**self).take_error()
    }
}

impl<T: Vad + ?Sized> Vad for Box<T> {
    fn frame_len(&self) -> usize {
        (**self).frame_len()
    }
    fn prob(&mut self, frame: &[f32]) -> f32 {
        (**self).prob(frame)
    }
    fn reset(&mut self) {
        (**self).reset();
    }
    fn take_error(&mut self) -> Option<String> {
        (**self).take_error()
    }
}

impl<T: Asr + ?Sized> Asr for &mut T {
    fn transcribe(&mut self, samples: &[f32]) -> Result<Transcript, AsrError> {
        (**self).transcribe(samples)
    }
    fn set_hotwords(&mut self, words: &[String], alpha: f32) {
        (**self).set_hotwords(words, alpha);
    }
}

impl<T: Asr + ?Sized> Asr for Box<T> {
    fn transcribe(&mut self, samples: &[f32]) -> Result<Transcript, AsrError> {
        (**self).transcribe(samples)
    }
    fn set_hotwords(&mut self, words: &[String], alpha: f32) {
        (**self).set_hotwords(words, alpha);
    }
}

/// A VAD from the signal level alone: -50 dBFS gives 0, -35 dBFS gives 1. No model, no state.
/// Used in tests, and by the helper when the Silero model is missing.
#[derive(Debug, Clone, Copy, Default)]
pub struct EnergyVad;

impl EnergyVad {
    pub const FRAME_LEN: usize = 512;

    pub fn level_prob(frame: &[f32]) -> f32 {
        let rms = (frame.iter().map(|s| s * s).sum::<f32>() / frame.len().max(1) as f32).sqrt();
        let db = 20.0 * rms.max(1e-9).log10();
        ((db + 50.0) / 15.0).clamp(0.0, 1.0)
    }
}

impl Vad for EnergyVad {
    fn frame_len(&self) -> usize {
        Self::FRAME_LEN
    }
    fn prob(&mut self, frame: &[f32]) -> f32 {
        Self::level_prob(frame)
    }
    fn reset(&mut self) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn energy_vad_levels() {
        let mut v = EnergyVad;
        assert_eq!(v.prob(&[0.0; 512]), 0.0);
        assert_eq!(v.prob(&[0.3; 512]), 1.0);
        // -42.5 dBFS is the middle.
        let mid = 10f32.powf(-42.5 / 20.0);
        assert!((v.prob(&[mid; 512]) - 0.5).abs() < 0.01);
    }
}
