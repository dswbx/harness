//! Replay: run a bundle's audio again and compare with what was recorded.
//!
//! Example: the user says "recording X heard 'log in' instead of 'Login'". Replay with the
//! recorded settings must give no diff (else the pipeline is not deterministic). Replay with the
//! current settings shows what a fix changes.

use crate::bundle::Bundle;
use crate::config::PipelineConfig;
use crate::decision::Decision;
use crate::driver::Recorder;
use crate::timeline::{self, LabelRef, VoiceAction};
use crate::traits::{Asr, Vad};
use std::fmt;

/// Which settings a replay uses.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Settings {
    /// The settings in `recording.json`.
    Recorded,
    /// [`PipelineConfig::default`] of this build.
    Current,
}

impl Settings {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "recorded" => Some(Self::Recorded),
            "current" => Some(Self::Current),
            _ => None,
        }
    }
}

/// What a run produced: the decisions (pipeline, then timeline) and the Markdown.
#[derive(Debug, Clone, PartialEq)]
pub struct Output {
    pub decisions: Vec<Decision>,
    pub timeline_md: String,
}

/// The words a run knows: hotwords for the speech model, labels on screen (label fixes) and the
/// user's word list (word fixes).
#[derive(Debug, Clone, Copy, Default)]
pub struct Vocab<'a> {
    pub hotwords: &'a [String],
    pub labels: &'a [LabelRef],
    pub words: &'a [String],
}

/// Runs the whole pipeline on `audio`: segmenter, speech model, timeline.
pub fn run<V: Vad, A: Asr>(vad: V, asr: A, audio: &[f32], cfg: &PipelineConfig, vocab: Vocab, actions: &[VoiceAction]) -> Output {
    let mut r = Recorder::new(cfg.clone(), vad, asr, vocab.hotwords);
    let mut decisions = r.push(audio);
    decisions.extend(r.finish());
    let t = timeline::build(&decisions, actions, vocab.labels, vocab.words);
    decisions.extend(t.decisions);
    Output { decisions, timeline_md: t.markdown }
}

/// Runs a bundle again. Fails if its audio was pruned.
pub fn run_bundle<V: Vad, A: Asr>(vad: V, asr: A, bundle: &Bundle, settings: Settings) -> Result<Output, String> {
    let audio = bundle.audio.as_deref().ok_or("the bundle has no audio.wav (pruned?)")?;
    let cfg = match settings {
        Settings::Recorded => bundle.meta.settings.clone(),
        Settings::Current => PipelineConfig::default(),
    };
    let m = &bundle.meta;
    Ok(run(vad, asr, audio, &cfg, Vocab { hotwords: &m.hotwords, labels: &m.labels, words: &m.words }, &bundle.actions))
}

/// One line of a diff. Numbers are 1-based line numbers in the old and new text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DiffLine {
    Removed(usize, String),
    Added(usize, String),
}

/// The difference between a bundle and a replay. Timing fields are ignored.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Diff {
    pub decisions: Vec<DiffLine>,
    pub timeline: Vec<DiffLine>,
}

impl Diff {
    pub fn is_same(&self) -> bool {
        self.decisions.is_empty() && self.timeline.is_empty()
    }
}

/// Compares recorded decisions and Markdown with a replay. Errors the host wrote (the helper
/// refused a request or exited, [`Decision::is_host_error`]) are skipped: a replay cannot make them.
pub fn diff(old_decisions: &[Decision], old_md: &str, new: &Output) -> Diff {
    let lines = |d: &[Decision]| d.iter().filter(|d| !d.is_host_error()).map(Decision::to_compare_line).collect::<Vec<_>>();
    let md = |s: &str| s.lines().map(str::to_string).collect::<Vec<_>>();
    Diff { decisions: diff_lines(&lines(old_decisions), &lines(&new.decisions)), timeline: diff_lines(&md(old_md), &md(&new.timeline_md)) }
}

/// Longest-common-subsequence line diff. Equal head and tail lines are skipped first, so the
/// table stays small. A very large middle falls back to "all removed, all added".
pub fn diff_lines(a: &[String], b: &[String]) -> Vec<DiffLine> {
    let head = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    let tail = a[head..].iter().rev().zip(b[head..].iter().rev()).take_while(|(x, y)| x == y).count();
    let (a_mid, b_mid) = (&a[head..a.len() - tail], &b[head..b.len() - tail]);
    let (n, m) = (a_mid.len(), b_mid.len());
    let mut out = Vec::new();
    if n * m > 16_000_000 {
        out.extend(a_mid.iter().enumerate().map(|(i, l)| DiffLine::Removed(head + i + 1, l.clone())));
        out.extend(b_mid.iter().enumerate().map(|(j, l)| DiffLine::Added(head + j + 1, l.clone())));
        return out;
    }
    // lcs[i][j] = LCS length of a_mid[i..] and b_mid[j..].
    let w = m + 1;
    let mut lcs = vec![0u32; (n + 1) * w];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            lcs[i * w + j] = if a_mid[i] == b_mid[j] { lcs[(i + 1) * w + j + 1] + 1 } else { lcs[(i + 1) * w + j].max(lcs[i * w + j + 1]) };
        }
    }
    let (mut i, mut j) = (0, 0);
    while i < n || j < m {
        if i < n && j < m && a_mid[i] == b_mid[j] {
            i += 1;
            j += 1;
        } else if i < n && (j == m || lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) {
            out.push(DiffLine::Removed(head + i + 1, a_mid[i].clone()));
            i += 1;
        } else {
            out.push(DiffLine::Added(head + j + 1, b_mid[j].clone()));
            j += 1;
        }
    }
    out
}

fn write_lines(f: &mut fmt::Formatter<'_>, lines: &[DiffLine]) -> fmt::Result {
    for l in lines {
        match l {
            DiffLine::Removed(n, s) => writeln!(f, "  - {n:>4} {s}")?,
            DiffLine::Added(n, s) => writeln!(f, "  + {n:>4} {s}")?,
        }
    }
    Ok(())
}

impl fmt::Display for Diff {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.is_same() {
            return writeln!(f, "same: decisions and timeline.md match (decode_ms ignored)");
        }
        if !self.decisions.is_empty() {
            writeln!(f, "decisions.jsonl differs (- recorded, + replay, line numbers):")?;
            write_lines(f, &self.decisions)?;
        }
        if !self.timeline.is_empty() {
            writeln!(f, "timeline.md differs (- recorded, + replay, line numbers):")?;
            write_lines(f, &self.timeline)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn line_diff() {
        assert!(diff_lines(&s(&["a", "b"]), &s(&["a", "b"])).is_empty());
        assert_eq!(
            diff_lines(&s(&["a", "b", "c", "d"]), &s(&["a", "x", "c", "d", "e"])),
            vec![DiffLine::Removed(2, "b".into()), DiffLine::Added(2, "x".into()), DiffLine::Added(5, "e".into())]
        );
        assert_eq!(diff_lines(&s(&["a"]), &s(&[])), vec![DiffLine::Removed(1, "a".into())]);
    }

    #[test]
    fn decode_ms_is_ignored() {
        let a = Decision::Partial { utt: 1, t: 500, from: 0, to: 500, decode_ms: 40, text: "hi".into() };
        let b = Decision::Partial { utt: 1, t: 500, from: 0, to: 500, decode_ms: 90, text: "hi".into() };
        let out = Output { decisions: vec![b], timeline_md: "x\n".into() };
        assert!(diff(&[a], "x", &out).is_same());
        // An error the host wrote is not part of the pipeline: no diff.
        let out = Output { decisions: vec![], timeline_md: "x".into() };
        assert!(diff(&[Decision::host_error(5, "the voice helper exited")], "x", &out).is_same());
        assert!(!diff(&[Decision::Error { t: 5, msg: "final utt 1: x".into() }], "x", &out).is_same());
        let out = Output { decisions: vec![], timeline_md: "y".into() };
        let d = diff(&[], "x", &out);
        assert!(!d.is_same());
        assert!(d.to_string().contains("+    1 y"), "{d}");
    }
}
