//! Voice input types (ADR 0044): what a Frontend sends with a recording, the live text it gets
//! back, and the state of the voice download.
//!
//! The live text (`VoiceLive`) goes over its own channel and never into the Session Log. The log
//! gets one `VoiceRecorded` Event per stopped recording.

use serde::{Deserialize, Serialize};
use specta::Type;

use super::*;

/// Where the user spoke.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum VoiceSurface {
    #[default]
    Chat,
    Canvas,
}

impl VoiceSurface {
    pub fn as_str(self) -> &'static str {
        match self {
            VoiceSurface::Chat => "chat",
            VoiceSurface::Canvas => "canvas",
        }
    }
}

/// A label on screen when the recording started (a button, a box on the board). The core uses it
/// to suggest fixes when a spoken word sounds like it ("log in" for `Login`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct VoiceLabel {
    /// The element id, if the label belongs to one.
    #[serde(default)]
    pub id: Option<String>,
    pub label: String,
}

/// What a UI action was done to.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(default)]
pub struct VoiceTarget {
    pub id: String,
    pub label: String,
    /// The element type, for example `rect` or `message`.
    #[serde(rename = "type")]
    pub kind: String,
}

/// One UI action during a recording. Times are audio ms since the first sample (the Frontend maps
/// its clock to audio time).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
pub struct VoiceAction {
    #[specta(type = specta_typescript::Number)]
    pub t_ms: f64,
    #[serde(default)]
    #[specta(type = Option<specta_typescript::Number>)]
    pub end_ms: Option<f64>,
    /// For example `el.select`, `el.move`, `text.select`.
    pub kind: String,
    #[serde(default)]
    pub target: VoiceTarget,
    #[serde(default)]
    #[specta(type = specta_typescript::Unknown)]
    pub detail: Json,
    /// How the Frontend describes the action ("moved the Login box right").
    #[serde(default)]
    pub text: Option<String>,
    /// `performance.now()` at the action, to check the clock mapping later.
    #[serde(default)]
    #[specta(type = Option<specta_typescript::Number>)]
    pub perf_ms: Option<f64>,
}

/// One `AudioContext.getOutputTimestamp()` reading: the audio clock and `performance.now()` at the
/// same moment.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, Type)]
#[serde(default)]
pub struct VoiceClockSample {
    /// Seconds of audio context time.
    #[specta(type = specta_typescript::Number)]
    pub context_time: f64,
    /// `performance.now()` ms.
    #[specta(type = specta_typescript::Number)]
    pub performance_time: f64,
}

/// How the Frontend mapped its clock to audio time. Stored as is in the Voice Bundle, so a later
/// debug can see clock stalls. Every field is optional.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, Type)]
#[serde(default)]
pub struct VoiceClock {
    /// `output-timestamp` or `perf-fallback`.
    pub method: Option<String>,
    pub sample_rate: Option<u32>,
    /// The audio context frame of the first sample sent.
    #[specta(type = Option<specta_typescript::Number>)]
    pub start_frame: Option<f64>,
    /// `performance.now()` when capture started.
    #[specta(type = Option<specta_typescript::Number>)]
    pub perf_at_start: Option<f64>,
    pub samples: Vec<VoiceClockSample>,
    /// The input device label, if the browser gave one.
    pub device: Option<String>,
}

/// Live text of a recording, while it runs. Sent on the recording's own channel, never logged.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "type")]
pub enum VoiceLive {
    /// Speech started (`speaking`) or stopped, at `t_ms` audio ms.
    Vad {
        speaking: bool,
        #[specta(type = specta_typescript::Number)]
        t_ms: u64,
    },
    /// Text so far of utterance `utt`; a later one replaces it.
    Partial { utt: u32, text: String },
    /// The final text of utterance `utt`. `lang`: ISO 639-3 code (`eng`, `deu`) of its longest
    /// sentence, when the guess is reliable.
    Final { utt: u32, text: String, lang: Option<String> },
    /// Something went wrong. The recording may still be stopped.
    Error { message: String },
}

/// A row of a recording's timeline: what was said between two UI actions, or one UI action.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum VoiceItemKind {
    Speech,
    Action,
}

/// One row of a recording's timeline (the lines of `timeline.md` without the label fixes).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct VoiceTimelineItem {
    /// Audio ms since the first sample.
    #[specta(type = specta_typescript::Number)]
    pub t_ms: u64,
    pub kind: VoiceItemKind,
    /// The words (fillers left out), or the action as the timeline says it.
    pub text: String,
    /// The action's kind (`el.select`, `panel.switch`). Actions only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action_kind: Option<String>,
    /// The action's line in `actions.jsonl`, from 0: what `Prompt.voice_excluded` names. Actions only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<u32>,
}

/// Actions of one recording the user left out of the Agent's timeline (unticked in the prompt box).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
pub struct VoiceExcluded {
    pub recording_id: String,
    /// Lines of the recording's `actions.jsonl`, from 0 (`VoiceTimelineItem.action`).
    #[serde(default)]
    pub actions: Vec<u32>,
}

/// A Voice Recording a prompt carried, as the message shows it (`TurnStarted.voice_timelines`):
/// counts and the timeline the Agent got, after the user's exclusions.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
pub struct VoiceTurnTimeline {
    pub recording_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(type = Option<specta_typescript::Number>)]
    pub duration_ms: Option<u64>,
    /// Words the Agent got (fillers left out).
    #[serde(default)]
    pub words: u32,
    /// Actions the Agent got.
    #[serde(default)]
    pub actions: u32,
    /// Actions the user left out.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub excluded: u32,
    /// At most `VOICE_TURN_ITEMS` rows, each text at most `VOICE_ITEM_CHARS` characters.
    #[serde(default)]
    pub items: Vec<VoiceTimelineItem>,
    /// Rows left out after the cap.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub more: u32,
}

fn is_zero(n: &u32) -> bool {
    *n == 0
}

/// Rows of a timeline a `TurnStarted` keeps per recording; the attachment has them all.
pub const VOICE_TURN_ITEMS: usize = 200;
/// Characters of a row's text a `TurnStarted` keeps.
pub const VOICE_ITEM_CHARS: usize = 400;

/// Whether voice input can be used now. `Off`: turned off. `Unsupported`: this Mac cannot run the
/// helper (v1 is Apple Silicon only). `Downloading`: bytes of the helper and models so far.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(tag = "type")]
pub enum VoiceState {
    #[default]
    Off,
    Unsupported,
    Downloading {
        #[specta(type = specta_typescript::Number)]
        done: u64,
        #[specta(type = specta_typescript::Number)]
        total: u64,
    },
    Ready,
    /// The download or the helper failed. Saving the setting again (Retry) tries again.
    Failed {
        error: String,
    },
}

/// `GetVoiceStatus`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct VoiceStatus {
    pub state: VoiceState,
    /// The helper and models are on disk.
    pub installed: bool,
    /// Size of the model download in bytes (the helper adds about 30 MB), for the consent text.
    #[specta(type = specta_typescript::Number)]
    pub download_bytes: u64,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shapes() {
        let l = serde_json::to_value(VoiceLive::Final { utt: 1, text: "hi".into(), lang: Some("eng".into()) }).unwrap();
        assert_eq!(l, serde_json::json!({"type": "Final", "utt": 1, "text": "hi", "lang": "eng"}));
        let a: VoiceAction = serde_json::from_str(r#"{"t_ms":1.5,"kind":"el.select"}"#).unwrap();
        assert_eq!((a.target, a.detail, a.text), (VoiceTarget::default(), Json::Null, None));
        let c: VoiceClock = serde_json::from_str(r#"{"method":"output-timestamp","samples":[{"context_time":1.0}],"later":1}"#).unwrap();
        assert_eq!(c.samples[0].performance_time, 0.0);
        assert_eq!(serde_json::to_value(VoiceSurface::Canvas).unwrap(), "canvas");
    }
}
