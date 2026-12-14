//! Every number the pipeline uses. Stored in `recording.json`, so a replay can run with the
//! settings of the recording or with the current ones. A field an older file lacks takes its
//! default (`serde(default)`).

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PipelineConfig {
    /// Outside an utterance, a frame with a speech probability at or above this counts as speech.
    pub speech_on: f32,
    /// Inside an utterance, a frame at or above this still counts as speech (hysteresis).
    pub speech_off: f32,
    /// Speech frames in a row before an utterance opens (2 frames = 64 ms).
    pub min_speech_frames: u32,
    /// Audio before the speech onset that goes into the decode. With 200-800 ms, TDT sometimes
    /// dropped the second word ("Kannst du" -> "Kannst"). From 1 s on it was stable.
    pub preroll_ms: u32,
    /// Audio after the end of speech that goes into the decode.
    pub postroll_ms: u32,
    /// Silence before a "not speaking" VAD decision.
    pub report_silence_ms: u32,
    /// Silence that closes an utterance (reason `vad`).
    pub vad_silence_ms: u32,
    /// Longest utterance. Longer speech is cut at the quietest spot (reason `max`).
    pub max_utt_ms: u32,
    /// A partial decode after each this much new audio in an open utterance. 0 = no partials.
    pub partial_interval_ms: u32,
    /// No partial before the open utterance has this much audio.
    pub partial_min_ms: u32,
    /// Hotword boost strength for the speech model.
    pub hotword_alpha: f32,
    /// Onset search: how far back from the VAD start the level walk-back may go.
    pub onset_max_back_ms: u32,
    /// Onset search: window size of one level step.
    pub onset_win_ms: u32,
    /// Onset search: the noise floor is measured from this far before the VAD start ...
    pub noise_from_ms: u32,
    /// ... to this far before the VAD start.
    pub noise_to_ms: u32,
    /// Onset search: the noise floor is this quantile of the window levels (0.2 = 20 %).
    pub noise_quantile: f32,
    /// Onset search: a level above `noise * onset_noise_factor` counts as speech.
    pub onset_noise_factor: f32,
    /// Onset search: the speech level threshold is never below this RMS.
    pub onset_min_level: f32,
    /// Cut at max length: look for the quietest spot in this much audio before the cut.
    pub cut_window_ms: u32,
    /// Cut at max length: never cut closer than this to the utterance start.
    pub cut_min_ms: u32,
    /// Cut at max length: size of one level window.
    pub cut_win_ms: u32,
    /// Final pass: closed utterances are decoded again in pieces of at most this length (from the
    /// first one's start to the last one's end), so a short utterance gets the speech around it.
    /// 0 = no final pass. A `recording.json` from before the final pass lacks the field: 0, so a
    /// replay with its settings stays the same.
    #[serde(default)]
    pub pass_max_ms: u32,
}

impl Default for PipelineConfig {
    /// The values the spike (`spikes/voice-parakeet`) tested.
    fn default() -> Self {
        Self {
            speech_on: 0.5,
            speech_off: 0.35,
            min_speech_frames: 2,
            preroll_ms: 1000,
            postroll_ms: 200,
            report_silence_ms: 150,
            vad_silence_ms: 700,
            max_utt_ms: 25_000,
            partial_interval_ms: 500,
            partial_min_ms: 300,
            hotword_alpha: 1.0,
            onset_max_back_ms: 500,
            onset_win_ms: 10,
            noise_from_ms: 1300,
            noise_to_ms: 300,
            noise_quantile: 0.2,
            onset_noise_factor: 3.0,
            onset_min_level: 0.002,
            cut_window_ms: 2000,
            cut_min_ms: 1000,
            cut_win_ms: 20,
            pass_max_ms: 25_000,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_fields_take_defaults() {
        let c: PipelineConfig = serde_json::from_str(r#"{"vad_silence_ms":900,"unknown_later_field":1}"#).expect("parse");
        assert_eq!(c.vad_silence_ms, 900);
        assert_eq!(c.preroll_ms, 1000);
        // Older files have no final pass.
        assert_eq!(c.pass_max_ms, 0);
        assert_eq!(PipelineConfig::default().pass_max_ms, 25_000);
        let back: PipelineConfig = serde_json::from_str(&serde_json::to_string(&c).expect("json")).expect("parse");
        assert_eq!(back, c);
    }
}
