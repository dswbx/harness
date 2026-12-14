//! What the pipeline did and why. One decision is one line of `decisions.jsonl`.
//!
//! Every variant has `t`: the audio ms at which the decision was made. The other fields give the
//! reason (probabilities, silence lengths, windows). Only `decode_ms` depends on the machine and
//! its load: [`Decision::without_timing`] clears it, so two runs can be compared.

use serde::{Deserialize, Serialize};

/// Why an utterance closed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CloseWhy {
    /// Silence for `vad_silence_ms`.
    Vad,
    /// The recording stopped.
    Stop,
    /// The utterance reached `max_utt_ms`.
    Max,
}

/// A word of a final, in absolute audio ms.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FinalWord {
    pub w: String,
    /// Start ms.
    pub s: u64,
    /// End ms.
    pub e: u64,
    /// True if the model put the start before the speech onset and it was moved to the onset.
    #[serde(default, skip_serializing_if = "is_false")]
    pub clamped: bool,
}

/// The language of one sentence of a final.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LangSegment {
    pub text: String,
    /// ISO 639-3 code (`eng`, `deu`), or none if there were too few letters.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conf: Option<f64>,
    /// False for short text or low confidence: show it as a guess.
    pub reliable: bool,
    /// Why it is (not) reliable, in words.
    pub why: String,
}

/// The word an action was placed after.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WordRef {
    pub w: String,
    pub s: u64,
}

fn is_false(b: &bool) -> bool {
    !*b
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "k", rename_all = "snake_case")]
pub enum Decision {
    /// The VAD state changed. `at` is where speech started or stopped, `p` the probability of
    /// the frame that decided it.
    Vad {
        t: u64,
        at: u64,
        speaking: bool,
        p: f64,
    },
    /// An utterance opened. `onset` is the speech start after the level walk-back
    /// (`onset_why` says how it was found); decoding starts at `preroll_from`.
    Open {
        utt: u32,
        t: u64,
        vad_start: u64,
        onset: u64,
        onset_why: String,
        preroll_from: u64,
    },
    /// Live text for the open utterance, decoded from `from` to `to`.
    Partial {
        utt: u32,
        t: u64,
        from: u64,
        to: u64,
        decode_ms: u64,
        text: String,
    },
    /// An utterance closed. `cut` is the end of the decoded audio. `speech_end` is where the
    /// last silence started, if the speaker was silent. `cut_window` is the range searched for
    /// the quietest spot (reason `max` only).
    Close {
        utt: u32,
        t: u64,
        why: CloseWhy,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        speech_end: Option<u64>,
        silence_ms: u64,
        cut: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cut_window: Option<[u64; 2]>,
    },
    /// The final text of an utterance, decoded from `start` to `end`.
    Final {
        utt: u32,
        t: u64,
        start: u64,
        end: u64,
        decode_ms: u64,
        text: String,
        words: Vec<FinalWord>,
    },
    /// The final pass (ADR 0047): utterances `utts` decoded again as one piece, from `from` to
    /// `to`, so each word has the speech around it (a short utterance alone is often misheard).
    /// Its text and words replace the finals of those utterances.
    Pass {
        t: u64,
        utts: Vec<u32>,
        from: u64,
        to: u64,
        decode_ms: u64,
        text: String,
        words: Vec<FinalWord>,
    },
    /// Language per sentence of a final.
    Lang {
        utt: u32,
        t: u64,
        segments: Vec<LangSegment>,
    },
    /// Where the timeline put an action (index into `actions.jsonl`), and by which rule.
    Merge {
        t: u64,
        action: usize,
        kind: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        after: Option<WordRef>,
        rule: String,
    },
    /// A suggested label fix: words `from` sound like the on-screen label `to`.
    LabelFix {
        t: u64,
        from: String,
        to: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        dist: f64,
    },
    /// Words `from` sound like `to`, a word of the user's word list (Settings › Voice): the text
    /// and the timeline say `to`. Also a word list word heard in other case ("turso" → "Turso").
    WordFix {
        t: u64,
        from: String,
        to: String,
        dist: f64,
    },
    /// A filler word left out of the Agent's text.
    Filler {
        t: u64,
        utt: u32,
        word: String,
    },
    Error {
        t: u64,
        msg: String,
    },
    /// A kind a newer build wrote.
    #[serde(other)]
    Unknown,
}

/// The start of the `msg` of an [`Decision::Error`] that the host wrote, not the pipeline: the
/// helper refused a request or exited. A replay never makes these, so a diff skips them.
pub const HOST_ERROR: &str = "host: ";

/// Fields that depend on the machine, not on the input. Diffs ignore them. Each is a number
/// field with another field after it (see [`Decision::to_compare_line`]).
pub const TIMING_FIELDS: &[&str] = &["decode_ms"];

impl Decision {
    /// Audio ms at which the decision was made (0 for `Unknown`).
    pub fn t(&self) -> u64 {
        match self {
            Decision::Vad { t, .. }
            | Decision::Open { t, .. }
            | Decision::Partial { t, .. }
            | Decision::Close { t, .. }
            | Decision::Final { t, .. }
            | Decision::Pass { t, .. }
            | Decision::Lang { t, .. }
            | Decision::Merge { t, .. }
            | Decision::LabelFix { t, .. }
            | Decision::WordFix { t, .. }
            | Decision::Filler { t, .. }
            | Decision::Error { t, .. } => *t,
            Decision::Unknown => 0,
        }
    }

    /// An error the host saw (the helper refused a request or exited), at audio ms `t`.
    pub fn host_error(t: u64, msg: &str) -> Decision {
        Decision::Error { t, msg: format!("{HOST_ERROR}{msg}") }
    }

    /// Whether the host wrote this decision (see [`HOST_ERROR`]).
    pub fn is_host_error(&self) -> bool {
        matches!(self, Decision::Error { msg, .. } if msg.starts_with(HOST_ERROR))
    }

    /// The same decision with timing fields set to 0, for comparing two runs.
    pub fn without_timing(&self) -> Decision {
        let mut d = self.clone();
        if let Decision::Partial { decode_ms, .. } | Decision::Final { decode_ms, .. } | Decision::Pass { decode_ms, .. } = &mut d {
            *decode_ms = 0;
        }
        d
    }

    /// One JSON line (no newline).
    pub fn to_line(&self) -> String {
        // Serializing these plain types cannot fail.
        serde_json::to_string(self).unwrap_or_default()
    }

    /// One JSON line without timing fields, for diffs. Keeps the field order of [`Self::to_line`].
    pub fn to_compare_line(&self) -> String {
        let mut line = self.without_timing().to_line();
        for f in TIMING_FIELDS {
            line = line.replace(&format!("\"{f}\":0,"), "");
        }
        line
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_shape() {
        let d = Decision::Close { utt: 2, t: 4100, why: CloseWhy::Vad, speech_end: Some(3400), silence_ms: 704, cut: 3600, cut_window: None };
        assert_eq!(d.to_line(), r#"{"k":"close","utt":2,"t":4100,"why":"vad","speech_end":3400,"silence_ms":704,"cut":3600}"#);
        let f = Decision::Final {
            utt: 1,
            t: 10,
            start: 0,
            end: 10,
            decode_ms: 55,
            text: "hi".into(),
            words: vec![FinalWord { w: "hi".into(), s: 1, e: 2, clamped: true }],
        };
        assert!(!f.to_compare_line().contains("decode_ms"));
        let mut slower = f.clone();
        if let Decision::Final { decode_ms, .. } = &mut slower {
            *decode_ms = 900;
        }
        assert_eq!(slower.to_compare_line(), f.to_compare_line());
        assert_eq!(
            f.without_timing().to_line(),
            r#"{"k":"final","utt":1,"t":10,"start":0,"end":10,"decode_ms":0,"text":"hi","words":[{"w":"hi","s":1,"e":2,"clamped":true}]}"#
        );
        let lf = Decision::LabelFix { t: 1, from: "log in".into(), to: "Login".into(), id: None, dist: 0.2 };
        assert!(lf.to_line().starts_with(r#"{"k":"label_fix""#));
    }

    #[test]
    fn unknown_kind_from_a_newer_build() {
        let d: Decision = serde_json::from_str(r#"{"k":"brand_new","t":5,"x":1}"#).expect("parse");
        assert_eq!(d, Decision::Unknown);
        let back: Decision = serde_json::from_str(r#"{"k":"error","t":5,"msg":"x"}"#).expect("parse");
        assert_eq!(back.t(), 5);
    }
}
