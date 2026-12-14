//! Splits audio into utterances: VAD with hysteresis and pre-roll, onset from the signal level,
//! close on silence, stop or max length. No transport, no clock: it only sees samples, one VAD
//! frame per [`Segmenter::step`], so the result does not depend on how the audio was chunked.
//!
//! It keeps only the audio it can still read (the open utterance, or the look-back of the next
//! onset and pre-roll), so a long recording does not grow its memory. Sample indexes stay
//! absolute: sample 0 is the first sample of the recording.

use crate::audio::samples_to_ms as ms;
use crate::config::PipelineConfig;
use crate::decision::{CloseWhy, Decision};
use crate::traits::Vad;

const SAMPLES_PER_MS: usize = crate::audio::SAMPLES_PER_MS;

fn samples(ms: u32) -> usize {
    ms as usize * SAMPLES_PER_MS
}

/// A closed utterance: the audio to decode and the close decision.
pub(crate) struct Span {
    pub utt: u32,
    /// First sample to decode (includes pre-roll).
    pub start: usize,
    /// End sample to decode (includes post-roll).
    pub end: usize,
    /// Speech onset sample. Word starts are clamped to it.
    pub onset: usize,
    pub close: Decision,
}

pub(crate) enum SegEvent {
    Decision(Decision),
    Closed(Span),
}

struct OpenUtt {
    id: u32,
    start: usize,
    onset: usize,
    speaking_reported: bool,
    silence_start: Option<usize>,
}

/// Audio that is dropped only when at least this much can go (30 s), so the copy of what is kept
/// happens rarely.
const DROP_AT_LEAST: usize = 30 * 16_000;

/// The audio the segmenter can still read, with absolute sample indexes: `buf[0]` is sample
/// `base`. Older samples are dropped.
pub(crate) struct Audio {
    base: usize,
    buf: Vec<f32>,
}

impl Audio {
    /// Samples received so far (dropped ones too).
    pub fn received(&self) -> usize {
        self.base + self.buf.len()
    }

    /// Samples `from..to`, absolute. They must not have been dropped.
    pub fn get(&self, from: usize, to: usize) -> &[f32] {
        debug_assert!(from >= self.base, "sample {from} was dropped (audio kept from {})", self.base);
        let from = from.saturating_sub(self.base);
        &self.buf[from..to.saturating_sub(self.base).max(from)]
    }

    fn drop_before(&mut self, at: usize) {
        let n = at.saturating_sub(self.base).min(self.buf.len());
        self.buf.drain(..n);
        self.base += n;
    }
}

impl From<Vec<f32>> for Audio {
    fn from(buf: Vec<f32>) -> Self {
        Self { base: 0, buf }
    }
}

pub(crate) struct Segmenter<V: Vad> {
    cfg: PipelineConfig,
    vad: V,
    audio: Audio,
    /// Drop old audio once this much can go (tests set it to never).
    drop_at_least: usize,
    /// Next sample the VAD looks at.
    pos: usize,
    cand_start: Option<usize>,
    cand_frames: u32,
    utt: Option<OpenUtt>,
    next_id: u32,
    /// End of the last closed utterance. The next pre-roll never reaches before it.
    last_end: usize,
    /// Audio from here on is kept (the final pass still has to decode it).
    hold: Option<usize>,
}

impl<V: Vad> Segmenter<V> {
    pub fn new(cfg: PipelineConfig, mut vad: V) -> Self {
        vad.reset();
        Self {
            cfg,
            vad,
            audio: Audio::from(Vec::new()),
            drop_at_least: DROP_AT_LEAST,
            pos: 0,
            cand_start: None,
            cand_frames: 0,
            utt: None,
            next_id: 1,
            last_end: 0,
            hold: None,
        }
    }

    /// Keeps the audio from `at` on (or stops keeping it, `None`), for the final pass.
    pub fn hold_from(&mut self, at: Option<usize>) {
        self.hold = at;
    }

    /// Samples `from..to` (absolute) of audio still kept: the open or just closed utterance.
    pub fn audio(&self, from: usize, to: usize) -> &[f32] {
        self.audio.get(from, to)
    }

    /// Samples received so far.
    pub fn received(&self) -> usize {
        self.audio.received()
    }

    /// Samples the VAD has looked at.
    pub fn pos(&self) -> usize {
        self.pos
    }

    /// (id, start sample, onset sample) of the open utterance.
    pub fn open_utt(&self) -> Option<(u32, usize, usize)> {
        self.utt.as_ref().map(|u| (u.id, u.start, u.onset))
    }

    pub fn push_audio(&mut self, samples: &[f32]) {
        let keep = self.keep_from();
        if keep.saturating_sub(self.audio.base) >= self.drop_at_least {
            self.audio.drop_before(keep);
        }
        self.audio.buf.extend_from_slice(samples);
    }

    /// The first sample a later step can read. In an utterance: its start (decodes, partials and
    /// the max-length cut read from there; the next onset never goes before its end). Outside one:
    /// how far the next onset search and pre-roll can look back from the next speech start, but
    /// never before the end of the last utterance. Never after `hold` (the final pass).
    fn keep_from(&self) -> usize {
        let hold = self.hold.unwrap_or(usize::MAX);
        if let Some(u) = &self.utt {
            return u.start.min(hold);
        }
        let c = &self.cfg;
        let back = samples(c.noise_from_ms.max(c.noise_to_ms).max(c.onset_max_back_ms.saturating_add(c.preroll_ms)));
        self.cand_start.unwrap_or(self.pos).saturating_sub(back).max(self.last_end).min(hold)
    }

    /// Runs one VAD frame if enough audio is there. Returns false if not.
    pub fn step(&mut self, out: &mut Vec<SegEvent>) -> bool {
        let n = self.vad.frame_len().max(1);
        if self.pos + n > self.audio.received() {
            return false;
        }
        let s = self.pos;
        let p = self.vad.prob(self.audio.get(s, s + n));
        self.pos += n;
        let now = self.pos;
        if let Some(msg) = self.vad.take_error() {
            out.push(SegEvent::Decision(Decision::Error { t: ms(now), msg: format!("vad: {msg}") }));
        }
        let p_out = (f64::from(p) * 1000.0).round() / 1000.0;

        let Some(u) = self.utt.as_mut() else {
            if p >= self.cfg.speech_on {
                let cs = *self.cand_start.get_or_insert(s);
                self.cand_frames += 1;
                if self.cand_frames >= self.cfg.min_speech_frames {
                    self.open(cs, p_out, out);
                }
            } else {
                self.cand_start = None;
                self.cand_frames = 0;
            }
            return true;
        };

        if p >= self.cfg.speech_off {
            u.silence_start = None;
            if !u.speaking_reported {
                u.speaking_reported = true;
                out.push(SegEvent::Decision(Decision::Vad { t: ms(now), at: ms(s), speaking: true, p: p_out }));
            }
        } else {
            let ss = *u.silence_start.get_or_insert(s);
            let sil = now - ss;
            if u.speaking_reported && sil >= samples(self.cfg.report_silence_ms) {
                u.speaking_reported = false;
                out.push(SegEvent::Decision(Decision::Vad { t: ms(now), at: ms(ss), speaking: false, p: p_out }));
            }
            if sil >= samples(self.cfg.vad_silence_ms) {
                let end = (ss + samples(self.cfg.postroll_ms)).min(now);
                self.close(CloseWhy::Vad, end, now, None, p_out, out);
                return true;
            }
        }

        if let Some(u) = &self.utt
            && now - u.start >= samples(self.cfg.max_utt_ms)
        {
            if u.silence_start.is_none() {
                // Speech goes on: cut at the quietest spot of the last `cut_window_ms` (most
                // likely a gap between words) and go on in a new utterance from there.
                let from = now.saturating_sub(samples(self.cfg.cut_window_ms)).max(u.start + samples(self.cfg.cut_min_ms));
                let cut = quietest(&self.audio, from, now, samples(self.cfg.cut_win_ms));
                self.close(CloseWhy::Max, cut, now, Some([ms(from), ms(now)]), p_out, out);
                self.open_at(cut, cut);
                let id = self.next_id - 1;
                out.push(SegEvent::Decision(Decision::Open {
                    utt: id,
                    t: ms(now),
                    vad_start: ms(cut),
                    onset: ms(cut),
                    onset_why: "continues after a max-length cut".into(),
                    preroll_from: ms(cut),
                }));
            } else {
                self.close(CloseWhy::Max, now, now, None, p_out, out);
            }
        }
        true
    }

    /// End of input: closes the open utterance with reason `stop`.
    pub fn finish(&mut self, out: &mut Vec<SegEvent>) {
        if self.utt.is_some() {
            let end = self.audio.received();
            self.close(CloseWhy::Stop, end, end, None, 0.0, out);
        }
    }

    fn open(&mut self, vad_start: usize, p: f64, out: &mut Vec<SegEvent>) {
        // Silero fires 0-350 ms after the real onset: find the onset from the signal level.
        let (onset, why) = onset(&self.audio, vad_start, self.last_end, &self.cfg);
        let start = onset.saturating_sub(samples(self.cfg.preroll_ms)).max(self.last_end);
        self.open_at(start, onset);
        let t = ms(self.pos);
        let utt = self.next_id - 1;
        out.push(SegEvent::Decision(Decision::Vad { t, at: ms(onset), speaking: true, p }));
        out.push(SegEvent::Decision(Decision::Open { utt, t, vad_start: ms(vad_start), onset: ms(onset), onset_why: why, preroll_from: ms(start) }));
    }

    fn open_at(&mut self, start: usize, onset: usize) {
        self.cand_start = None;
        self.cand_frames = 0;
        self.utt = Some(OpenUtt { id: self.next_id, start, onset, speaking_reported: true, silence_start: None });
        self.next_id += 1;
    }

    fn close(&mut self, why: CloseWhy, end: usize, now: usize, cut_window: Option<[u64; 2]>, p: f64, out: &mut Vec<SegEvent>) {
        let Some(u) = self.utt.take() else { return };
        if u.speaking_reported && matches!(why, CloseWhy::Stop | CloseWhy::Vad) {
            out.push(SegEvent::Decision(Decision::Vad { t: ms(now), at: ms(u.silence_start.unwrap_or(end)), speaking: false, p }));
        }
        let end = end.max(u.start);
        self.last_end = end;
        let close = Decision::Close {
            utt: u.id,
            t: ms(now),
            why,
            speech_end: u.silence_start.map(ms),
            silence_ms: u.silence_start.map_or(0, |ss| ms(now.saturating_sub(ss))),
            cut: ms(end),
            cut_window,
        };
        out.push(SegEvent::Closed(Span { utt: u.id, start: u.start, end, onset: u.onset, close }));
    }
}

/// RMS level of `win` samples from `at` (fewer at the end of the audio).
fn rms(audio: &Audio, at: usize, win: usize) -> f32 {
    let len = audio.received();
    let w = audio.get(at.min(len), (at + win).min(len));
    (w.iter().map(|x| x * x).sum::<f32>() / w.len().max(1) as f32).sqrt()
}

/// The real speech onset: walk back from the VAD start in small windows while the level stays
/// above the noise floor. The noise floor is measured in a window before the VAD start. Never
/// further back than `onset_max_back_ms` and never before `min` (the end of the last utterance).
/// Returns the onset sample and why it is there.
pub(crate) fn onset(audio: &Audio, vad_start: usize, min: usize, cfg: &PipelineConfig) -> (usize, String) {
    let win = samples(cfg.onset_win_ms).max(1);
    let noise_from = vad_start.saturating_sub(samples(cfg.noise_from_ms)).max(min);
    let noise_to = vad_start.saturating_sub(samples(cfg.noise_to_ms)).max(noise_from);
    let mut levels: Vec<f32> = (noise_from..noise_to).step_by(win).map(|at| rms(audio, at, win)).collect();
    levels.sort_by(f32::total_cmp);
    let idx = ((levels.len() as f32) * cfg.noise_quantile) as usize;
    let noise = levels.get(idx).copied().unwrap_or(0.0);
    let thresh = (noise * cfg.onset_noise_factor).max(cfg.onset_min_level);
    let lowest = vad_start.saturating_sub(samples(cfg.onset_max_back_ms)).max(min);
    let mut at = vad_start;
    while at >= lowest + win && rms(audio, at - win, win) > thresh {
        at -= win;
    }
    let why = if at == vad_start {
        format!("no level above {thresh:.4} before the VAD start (noise {noise:.4})")
    } else {
        let back = ms(vad_start - at);
        let limit = if at < lowest + win { ", hit the walk-back limit" } else { "" };
        format!("level above {thresh:.4} (noise {noise:.4}) from {back} ms before the VAD start{limit}")
    };
    (at, why)
}

/// Middle of the quietest window in `from..to` (falls back to `to`). Ties go to the earliest.
pub(crate) fn quietest(audio: &Audio, from: usize, to: usize, win: usize) -> usize {
    let win = win.max(2);
    (from..to.saturating_sub(win))
        .step_by(win / 2)
        .map(|at| (at, audio.get(at, at + win).iter().map(|x| x * x).sum::<f32>()))
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .map_or(to, |(at, _)| at + win / 2)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quietest_finds_the_gap() {
        let mut a = vec![0.5f32; 16_000];
        for x in &mut a[8000..8640] {
            *x = 0.01;
        }
        let len = a.len();
        let a = Audio::from(a);
        let at = quietest(&a, 0, len, 320);
        assert!((8000..8640).contains(&at), "{at}");
        assert_eq!(quietest(&a, 100, 100, 320), 100);
    }

    #[test]
    fn a_long_recording_keeps_little_audio_and_gives_the_same_decisions() {
        use crate::traits::EnergyVad;
        // A 47 s pattern: noise, 3 s of speech, 1 s pause, 32 s of speech (cut at max length),
        // 9 s of noise. The speech has short soft spots between "words".
        let sample = |i: usize| {
            let t = i % (47 * 16_000) / 16;
            if (2000..5000).contains(&t) || (6000..38_000).contains(&t) {
                0.2 * (i as f32 * 0.0864).sin() * if t % 1500 < 60 { 0.05 } else { 1.0 }
            } else {
                0.0005 * ((i % 7) as f32 - 3.0)
            }
        };
        let total = 20 * 60 * 16_000;
        let run = |drop: bool| {
            let mut seg = Segmenter::new(PipelineConfig::default(), EnergyVad);
            if !drop {
                seg.drop_at_least = usize::MAX;
            }
            let (mut out, mut kept, mut ev, mut chunk) = (Vec::new(), 0, Vec::new(), Vec::new());
            let take = |seg: &Segmenter<EnergyVad>, ev: &mut Vec<SegEvent>, out: &mut Vec<String>| {
                for e in ev.drain(..) {
                    out.push(match e {
                        SegEvent::Decision(d) => format!("{d:?}"),
                        // What the Recorder decodes must still be there.
                        SegEvent::Closed(s) => format!("{:?} {}..{} {}", s.close, s.start, s.end, seg.audio(s.start, s.end).iter().sum::<f32>()),
                    });
                }
            };
            for start in (0..total).step_by(1600) {
                chunk.clear();
                chunk.extend((start..start + 1600).map(sample));
                seg.push_audio(&chunk);
                kept = seg.audio.buf.len().max(kept);
                while seg.step(&mut ev) {
                    take(&seg, &mut ev, &mut out);
                }
            }
            seg.finish(&mut ev);
            take(&seg, &mut ev, &mut out);
            (out, kept)
        };
        let (out, kept) = run(true);
        let (all, kept_all) = run(false);
        assert_eq!(kept_all, total);
        assert!(kept < 60 * 16_000, "kept {kept} samples");
        assert!(out.iter().filter(|d| d.contains("why: Max")).count() >= 20, "max-length cuts happen");
        assert!(out.iter().filter(|d| d.starts_with("Close")).count() >= 50);
        assert_eq!(out, all, "dropping old audio changes no decision");
    }

    #[test]
    fn onset_walks_back_over_a_soft_start() {
        let cfg = PipelineConfig::default();
        // 1.5 s silence-ish, 200 ms soft speech, then loud speech from the "VAD start".
        let mut a = vec![0.0005f32; 24_000];
        a.extend(std::iter::repeat_n(0.004, 3200));
        let vad_start = a.len();
        a.extend(std::iter::repeat_n(0.2, 8000));
        let a = Audio::from(a);
        let (at, why) = onset(&a, vad_start, 0, &cfg);
        assert!((24_000..24_000 + 160).contains(&at), "{at} {why}");
        assert!(why.contains("200 ms before"), "{why}");
        // Never before `min`.
        let (at, _) = onset(&a, vad_start, vad_start - 800, &cfg);
        assert_eq!(at, vad_start - 800);
    }
}
