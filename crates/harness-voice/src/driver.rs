//! [`Recorder`]: one recording. Audio in, [`Decision`]s out.
//!
//! Everything runs on audio time, never on the wall clock: partials are decoded after each
//! `partial_interval_ms` of new audio in an open utterance, finals when an utterance closes. So
//! the same audio with the same settings always gives the same decisions (apart from
//! `decode_ms`), however it was chunked. That makes a replay exact.

use crate::audio::{SAMPLES_PER_MS, samples_to_ms as ms};
use crate::config::PipelineConfig;
use crate::decision::{Decision, FinalWord};
use crate::lang;
use crate::segmenter::{SegEvent, Segmenter, Span};
use crate::traits::{Asr, Transcript, Vad};
use std::time::Instant;

pub struct Recorder<V: Vad, A: Asr> {
    cfg: PipelineConfig,
    seg: Segmenter<V>,
    asr: A,
    /// Open utterance id the partial schedule belongs to, and the next sample a partial is due.
    partial_due: Option<(u32, usize)>,
}

impl<V: Vad, A: Asr> Recorder<V, A> {
    /// Starts a recording. Sets the hotwords on the speech model.
    pub fn new(cfg: PipelineConfig, vad: V, mut asr: A, hotwords: &[String]) -> Self {
        asr.set_hotwords(hotwords, cfg.hotword_alpha);
        Self { seg: Segmenter::new(cfg.clone(), vad), cfg, asr, partial_due: None }
    }

    pub fn config(&self) -> &PipelineConfig {
        &self.cfg
    }

    /// All audio so far.
    pub fn audio(&self) -> &[f32] {
        self.seg.audio()
    }

    /// Samples received so far.
    pub fn samples(&self) -> usize {
        self.seg.audio().len()
    }

    /// Length of the audio so far in ms.
    pub fn duration_ms(&self) -> u64 {
        ms(self.seg.audio().len())
    }

    /// The speech model, to reuse it after the recording.
    pub fn into_asr(self) -> A {
        self.asr
    }

    /// Adds audio. Returns the decisions it caused, in order.
    pub fn push(&mut self, samples: &[f32]) -> Vec<Decision> {
        self.seg.push_audio(samples);
        let mut out = Vec::new();
        let mut ev = Vec::new();
        while self.seg.step(&mut ev) {
            for e in ev.drain(..) {
                self.handle(e, &mut out);
            }
            self.maybe_partial(&mut out);
        }
        out
    }

    /// End of the recording: closes the open utterance (reason `stop`) and decodes it.
    pub fn finish(&mut self) -> Vec<Decision> {
        let mut out = Vec::new();
        let mut ev = Vec::new();
        self.seg.finish(&mut ev);
        for e in ev {
            self.handle(e, &mut out);
        }
        self.partial_due = None;
        out
    }

    fn handle(&mut self, e: SegEvent, out: &mut Vec<Decision>) {
        match e {
            SegEvent::Decision(d) => out.push(d),
            SegEvent::Closed(span) => self.finalize(span, out),
        }
    }

    fn maybe_partial(&mut self, out: &mut Vec<Decision>) {
        let interval = self.cfg.partial_interval_ms as usize * SAMPLES_PER_MS;
        if interval == 0 {
            return;
        }
        let Some((id, start, _)) = self.seg.open_utt() else {
            self.partial_due = None;
            return;
        };
        let pos = self.seg.pos();
        let due = match self.partial_due {
            Some((uid, due)) if uid == id => due,
            // A new utterance: the first partial is due one interval after it opened.
            _ => {
                self.partial_due = Some((id, pos + interval));
                return;
            }
        };
        if pos < due || pos - start < self.cfg.partial_min_ms as usize * SAMPLES_PER_MS {
            return;
        }
        let mut next = due;
        while next <= pos {
            next += interval;
        }
        self.partial_due = Some((id, next));
        let t = ms(pos);
        let started = Instant::now();
        match self.asr.transcribe(&self.seg.audio()[start..pos]) {
            Ok(tr) => out.push(Decision::Partial { utt: id, t, from: ms(start), to: t, decode_ms: elapsed_ms(started), text: tr.text }),
            Err(e) => out.push(Decision::Error { t, msg: format!("partial utt {id}: {e}") }),
        }
    }

    fn finalize(&mut self, span: Span, out: &mut Vec<Decision>) {
        let t = span.close.t();
        out.push(span.close);
        let started = Instant::now();
        let tr = match self.asr.transcribe(&self.seg.audio()[span.start..span.end]) {
            Ok(tr) => tr,
            Err(e) => {
                out.push(Decision::Error { t, msg: format!("final utt {}: {e}", span.utt) });
                Transcript::default()
            }
        };
        let decode_ms = elapsed_ms(started);
        let words = words_at(&tr, span.start, span.onset);
        let segments = lang::segments(&tr.text);
        out.push(Decision::Final { utt: span.utt, t, start: ms(span.start), end: ms(span.end), decode_ms, text: tr.text, words });
        if !segments.is_empty() {
            out.push(Decision::Lang { utt: span.utt, t, segments });
        }
    }
}

fn elapsed_ms(t: Instant) -> u64 {
    (t.elapsed().as_secs_f64() * 1000.0).round() as u64
}

/// Word times in absolute audio ms. TDT puts the first word after a pause about 300 ms too early
/// (inside the pre-roll), so starts are clamped to the measured speech onset.
pub(crate) fn words_at(tr: &Transcript, start: usize, onset: usize) -> Vec<FinalWord> {
    let offset = start as f64 / SAMPLES_PER_MS as f64;
    let floor = ms(onset);
    tr.words
        .iter()
        .map(|w| {
            let e = (offset + w.end_ms).round().max(0.0) as u64;
            let raw = (offset + w.start_ms).round().max(0.0) as u64;
            let min = floor.min(e);
            FinalWord { w: w.w.clone(), s: raw.max(min), e, clamped: raw < min }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::traits::Word;

    #[test]
    fn words_are_clamped_to_the_onset() {
        let tr = Transcript {
            text: "make this".into(),
            words: vec![Word { w: "make".into(), start_ms: 0.0, end_ms: 1200.0 }, Word { w: "this".into(), start_ms: 1300.0, end_ms: 1500.0 }],
        };
        // Slice starts at 2 s, onset at 3 s.
        let w = words_at(&tr, 32_000, 48_000);
        assert_eq!(w[0], FinalWord { w: "make".into(), s: 3000, e: 3200, clamped: true });
        assert_eq!(w[1], FinalWord { w: "this".into(), s: 3300, e: 3500, clamped: false });
        // A word that ends before the onset keeps start <= end.
        let tr = Transcript { text: "a".into(), words: vec![Word { w: "a".into(), start_ms: 0.0, end_ms: 100.0 }] };
        let w = words_at(&tr, 0, 16_000);
        assert_eq!((w[0].s, w[0].e, w[0].clamped), (100, 100, true));
    }
}
