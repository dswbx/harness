//! Transport-free speech segmentation: VAD (with hysteresis and pre-roll), EOU model
//! feeding, utterance open/close decisions. Synchronous; the async driver lives in
//! `session.rs`. All times are audio ms since the first sample (`sample_index / 16`).

use crate::audio::samples_to_ms as ms;
use crate::models::{Models, VAD_FRAME, Vad};
use parakeet_rs::ParakeetEOU;
use serde::Serialize;
use std::time::Instant;

const EOU_CHUNK: usize = 2560; // 160 ms
const SPEECH_ON: f32 = 0.5; // start speech at p >= ON (outside an utterance)
const SPEECH_OFF: f32 = 0.35; // inside an utterance, p >= OFF still counts as speech
const MIN_SPEECH_FRAMES: u32 = 2; // 64 ms of speech before an utterance opens
// Silero opens speech ~300 ms after the real onset. With 200-800 ms of pre-roll TDT
// sometimes dropped the 2nd word ("Kannst du" -> "Kannst") and put the first word at the
// slice start. From 1 s of lead-in audio on, it was stable in every test. Costs ~15 ms decode.
const PREROLL: usize = 16 * 1000;
const POSTROLL: usize = 16 * 200; // 200 ms after speech end
const REPORT_SILENCE_MS: f64 = 150.0; // VAD reports "not speaking" after this much silence
const EOU_MIN_SILENCE_MS: f64 = 150.0; // EOU may finalize once VAD silence >= this
const MAX_UTT_MS: f64 = 25_000.0;

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum EndReason {
    Vad,
    Eou,
    Stop,
    /// Force-finalized at MAX_UTT_MS (not in the spec's union; extra value).
    Max,
}

#[derive(Clone, Debug)]
pub struct UttSpan {
    pub id: u32,
    /// Sample range of the audio to decode (includes pre/post-roll).
    pub start: usize,
    pub end: usize,
    /// Sample where VAD detected speech (start without pre-roll).
    pub speech_start: usize,
    pub reason: EndReason,
    /// Audio ms where VAD silence began (end of speech), if in silence when closed.
    pub vad_end_ms: Option<f64>,
    /// Audio ms of the last EOU-model event during this utterance.
    pub eou_ms: Option<f64>,
    /// Audio ms of the input position when the decision to close was made.
    pub closed_at_ms: f64,
}

pub enum SegEvent {
    Vad { speaking: bool, t_ms: f64 },
    Eou { t_ms: f64, text: String },
    Closed(UttSpan),
}

struct OpenUtt {
    id: u32,
    start: usize,
    speech_start: usize,
    speaking_reported: bool,
    silence_start: Option<usize>,
    /// EOU fired during the current silence (before 150 ms had passed).
    eou_in_silence: bool,
    last_eou_ms: Option<f64>,
}

pub struct SegConfig {
    pub vad_silence_ms: f64,
}

pub struct Segmenter {
    cfg: SegConfig,
    audio: Vec<f32>,
    vad: Vad,
    vad_pos: usize,
    eou: Option<ParakeetEOU>,
    eou_pos: usize,
    eou_text: String,
    cand_start: Option<usize>,
    cand_frames: u32,
    utt: Option<OpenUtt>,
    next_id: u32,
    last_end: usize,
    pub eou_total_ms: f64,
    pub eou_chunks: u64,
}

impl Segmenter {
    pub fn new(models: &Models, cfg: SegConfig) -> Self {
        Self {
            cfg,
            audio: Vec::with_capacity(16_000 * 60),
            vad: models.vad(),
            vad_pos: 0,
            eou: models.eou.as_ref().map(ParakeetEOU::from_shared),
            eou_pos: 0,
            eou_text: String::new(),
            cand_start: None,
            cand_frames: 0,
            utt: None,
            next_id: 1,
            last_end: 0,
            eou_total_ms: 0.0,
            eou_chunks: 0,
        }
    }

    pub fn audio(&self) -> &[f32] {
        &self.audio
    }

    /// (utterance id, start sample, speech start sample) of the open utterance.
    pub fn open_utt(&self) -> Option<(u32, usize, usize)> {
        self.utt.as_ref().map(|u| (u.id, u.start, u.speech_start))
    }

    pub fn vad_stats(&self) -> (f64, u64) {
        (self.vad.total_ms, self.vad.frames)
    }

    /// Add samples; run VAD frames and EOU chunks in time order.
    pub fn push(&mut self, samples: &[f32]) -> Vec<SegEvent> {
        self.audio.extend_from_slice(samples);
        let mut ev = Vec::new();
        loop {
            let vad_next = self.vad_pos + VAD_FRAME;
            let eou_next = if self.eou.is_some() { self.eou_pos + EOU_CHUNK } else { usize::MAX };
            let next = vad_next.min(eou_next);
            if next > self.audio.len() {
                break;
            }
            if vad_next <= eou_next {
                self.vad_frame(&mut ev);
            } else {
                self.eou_chunk(&mut ev);
            }
        }
        ev
    }

    /// End of input: close the open utterance with reason `stop`.
    pub fn finish(&mut self) -> Vec<SegEvent> {
        let mut ev = Vec::new();
        if self.utt.is_some() {
            let end = self.audio.len();
            self.close(EndReason::Stop, end, &mut ev);
        }
        ev
    }

    fn vad_frame(&mut self, ev: &mut Vec<SegEvent>) {
        let s = self.vad_pos;
        let p = self.vad.prob(&self.audio[s..s + VAD_FRAME]);
        self.vad_pos += VAD_FRAME;
        let now = self.vad_pos;

        let Some(u) = self.utt.as_mut() else {
            if p >= SPEECH_ON {
                let cs = *self.cand_start.get_or_insert(s);
                self.cand_frames += 1;
                if self.cand_frames >= MIN_SPEECH_FRAMES {
                    self.open(cs, ev);
                }
            } else {
                self.cand_start = None;
                self.cand_frames = 0;
            }
            return;
        };

        if p >= SPEECH_OFF {
            u.silence_start = None;
            u.eou_in_silence = false;
            if !u.speaking_reported {
                u.speaking_reported = true;
                ev.push(SegEvent::Vad { speaking: true, t_ms: ms(s) });
            }
        } else {
            let ss = *u.silence_start.get_or_insert(s);
            let sil = ms(now - ss);
            if u.speaking_reported && sil >= REPORT_SILENCE_MS {
                u.speaking_reported = false;
                ev.push(SegEvent::Vad { speaking: false, t_ms: ms(ss) });
            }
            if u.eou_in_silence && sil >= EOU_MIN_SILENCE_MS {
                self.close(EndReason::Eou, (ss + POSTROLL).min(now), ev);
                return;
            }
            if sil >= self.cfg.vad_silence_ms {
                self.close(EndReason::Vad, (ss + POSTROLL).min(now), ev);
                return;
            }
        }

        if let Some(u) = &self.utt
            && ms(now - u.start) >= MAX_UTT_MS
        {
            let speaking = u.silence_start.is_none();
            if speaking {
                // Speech goes on: cut in the quietest spot of the last 2 s (most likely a gap
                // between words), then continue in a new utterance from there, no VAD event.
                let cut = quietest(&self.audio, now.saturating_sub(16 * 2000).max(u.start + 16 * 1000), now);
                self.close(EndReason::Max, cut, ev);
                self.open_at(cut, cut);
            } else {
                self.close(EndReason::Max, now, ev);
            }
        }
    }

    fn eou_chunk(&mut self, ev: &mut Vec<SegEvent>) {
        let s = self.eou_pos;
        self.eou_pos += EOU_CHUNK;
        let Some(eou) = self.eou.as_mut() else { return };
        let t = Instant::now();
        let r = eou.transcribe(&self.audio[s..s + EOU_CHUNK], true);
        self.eou_total_ms += t.elapsed().as_secs_f64() * 1000.0;
        self.eou_chunks += 1;
        let text = match r {
            Ok(t) => {
                if std::env::var_os("VP_DEBUG_EOU").is_some() && !t.is_empty() {
                    eprintln!("[eou] {:.0}ms {t:?}", ms(self.eou_pos));
                }
                t
            }
            Err(e) => {
                eprintln!("[eou] error: {e}");
                return;
            }
        };
        let Some(before) = text.strip_suffix(" [EOU]").or_else(|| text.strip_suffix("[EOU]")) else {
            self.eou_text.push_str(&text);
            return;
        };
        self.eou_text.push_str(before);
        let t_ms = ms(self.eou_pos);
        let text = std::mem::take(&mut self.eou_text).replace('\u{2581}', " ");
        ev.push(SegEvent::Eou { t_ms, text: text.trim().to_string() });
        let vad_now = self.vad_pos;
        let Some(u) = self.utt.as_mut() else { return };
        u.last_eou_ms = Some(t_ms);
        if let Some(ss) = u.silence_start {
            if ms(vad_now.saturating_sub(ss)) >= EOU_MIN_SILENCE_MS {
                self.close(EndReason::Eou, (ss + POSTROLL).min(self.audio.len()), ev);
            } else {
                u.eou_in_silence = true;
            }
        }
    }

    fn open(&mut self, vad_start: usize, ev: &mut Vec<SegEvent>) {
        // Silero fires 0-350 ms after the real onset; find it from the signal level.
        let speech_start = onset(&self.audio, vad_start, self.last_end);
        let start = speech_start.saturating_sub(PREROLL).max(self.last_end);
        self.open_at(start, speech_start);
        ev.push(SegEvent::Vad { speaking: true, t_ms: ms(speech_start) });
    }

    fn open_at(&mut self, start: usize, speech_start: usize) {
        self.cand_start = None;
        self.cand_frames = 0;
        self.utt =
            Some(OpenUtt { id: self.next_id, start, speech_start, speaking_reported: true, silence_start: None, eou_in_silence: false, last_eou_ms: None });
        self.next_id += 1;
    }

    fn close(&mut self, reason: EndReason, end: usize, ev: &mut Vec<SegEvent>) {
        let Some(u) = self.utt.take() else { return };
        let pos = self.vad_pos.max(self.eou_pos).min(self.audio.len());
        if u.speaking_reported && matches!(reason, EndReason::Stop | EndReason::Vad | EndReason::Eou) {
            ev.push(SegEvent::Vad { speaking: false, t_ms: ms(u.silence_start.unwrap_or(end)) });
        }
        let end = end.max(u.start);
        self.last_end = end;
        ev.push(SegEvent::Closed(UttSpan {
            id: u.id,
            start: u.start,
            end,
            speech_start: u.speech_start,
            reason,
            vad_end_ms: u.silence_start.map(ms),
            eou_ms: u.last_eou_ms,
            closed_at_ms: ms(if reason == EndReason::Stop { self.audio.len() } else { pos }),
        }));
    }
}

/// Real speech onset: walk back from the VAD start in 10 ms windows while the level stays
/// above the noise floor (measured 0.3-1.3 s before the VAD start). At most 500 ms back.
fn onset(audio: &[f32], vad_start: usize, min: usize) -> usize {
    const WIN: usize = 160; // 10 ms
    let rms = |at: usize| {
        let w = &audio[at..(at + WIN).min(audio.len())];
        (w.iter().map(|x| x * x).sum::<f32>() / w.len().max(1) as f32).sqrt()
    };
    let noise_from = vad_start.saturating_sub(16 * 1300).max(min);
    let noise_to = vad_start.saturating_sub(16 * 300).max(noise_from);
    let mut levels: Vec<f32> = (noise_from..noise_to).step_by(WIN).map(rms).collect();
    levels.sort_by(f32::total_cmp);
    let noise = levels.get(levels.len() / 5).copied().unwrap_or(0.0);
    let thresh = (noise * 3.0).max(0.002);
    let lowest = vad_start.saturating_sub(16 * 500).max(min);
    let mut at = vad_start;
    while at >= lowest + WIN && rms(at - WIN) > thresh {
        at -= WIN;
    }
    at
}

/// Middle of the quietest 20 ms window in `from..to` (falls back to `to`).
fn quietest(audio: &[f32], from: usize, to: usize) -> usize {
    const WIN: usize = 320;
    (from..to.saturating_sub(WIN))
        .step_by(WIN / 2)
        .map(|at| (at, audio[at..at + WIN].iter().map(|x| x * x).sum::<f32>()))
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .map_or(to, |(at, _)| at + WIN / 2)
}
