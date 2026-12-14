//! Segmenter + driver on scripted audio, with the energy VAD and a fake speech model. No model
//! files, so this runs in CI.

use harness_voice::bundle::{self, Bundle, RecordingMeta};
use harness_voice::decision::{CloseWhy, Decision};
use harness_voice::replay::{self, Settings};
use harness_voice::timeline::{LabelRef, Target, VoiceAction};
use harness_voice::{Asr, AsrError, EnergyVad, PipelineConfig, Recorder, Transcript, Word};

const SR: usize = 16;

/// Builds test audio piece by piece.
#[derive(Default)]
struct Audio(Vec<f32>);

impl Audio {
    fn silence(mut self, ms: usize) -> Self {
        self.0.extend(std::iter::repeat_n(0.0, ms * SR));
        self
    }
    /// A 220 Hz tone. RMS is `amp / sqrt(2)`.
    fn tone(mut self, ms: usize, amp: f32) -> Self {
        let start = self.0.len();
        self.0.extend((0..ms * SR).map(|i| amp * ((start + i) as f32 * 2.0 * std::f32::consts::PI * 220.0 / 16_000.0).sin()));
        self
    }
    /// Deterministic noise (a small LCG), uniform in -amp..amp.
    fn noise(mut self, ms: usize, amp: f32) -> Self {
        let mut x: u32 = 12345;
        self.0.extend((0..ms * SR).map(|_| {
            x = x.wrapping_mul(1_103_515_245).wrapping_add(12_345);
            amp * ((x >> 8) as f32 / (1u32 << 24) as f32 * 2.0 - 1.0)
        }));
        self
    }
}

/// A fake speech model: every run of loud 10 ms windows is one word (`w1`, `w2`, ...).
#[derive(Default)]
struct FakeAsr {
    /// Put the first word at 0 ms, like TDT after a pause.
    early_first: bool,
    calls: Vec<usize>,
    /// Hear nothing in input longer than this many samples (the final pass's pieces).
    empty_over: Option<usize>,
    hotwords: Vec<String>,
    alpha: f32,
}

impl Asr for FakeAsr {
    fn transcribe(&mut self, s: &[f32]) -> Result<Transcript, AsrError> {
        self.calls.push(s.len());
        if self.empty_over.is_some_and(|n| s.len() > n) {
            return Ok(Transcript::default());
        }
        let win = 10 * SR;
        let mut words: Vec<Word> = Vec::new();
        let mut cur: Option<(usize, usize)> = None;
        for (i, w) in s.chunks(win).enumerate() {
            let rms = (w.iter().map(|x| x * x).sum::<f32>() / w.len() as f32).sqrt();
            match (rms > 0.05, cur) {
                (true, None) => cur = Some((i, i)),
                (true, Some((a, _))) => cur = Some((a, i)),
                (false, Some((a, b))) => {
                    words.push(Word { w: format!("w{}", words.len() + 1), start_ms: (a * 10) as f64, end_ms: (b * 10 + 10) as f64 });
                    cur = None;
                }
                (false, None) => {}
            }
        }
        if let Some((a, b)) = cur {
            words.push(Word { w: format!("w{}", words.len() + 1), start_ms: (a * 10) as f64, end_ms: (b * 10 + 10) as f64 });
        }
        if self.early_first
            && let Some(w) = words.first_mut()
        {
            w.start_ms = 0.0;
        }
        let text = words.iter().map(|w| w.w.as_str()).collect::<Vec<_>>().join(" ");
        Ok(Transcript { text, words })
    }
    fn set_hotwords(&mut self, words: &[String], alpha: f32) {
        self.hotwords = words.to_vec();
        self.alpha = alpha;
    }
}

fn run_with(cfg: &PipelineConfig, audio: &[f32], chunk: usize, asr: FakeAsr) -> (Vec<Decision>, FakeAsr) {
    let mut r = Recorder::new(cfg.clone(), EnergyVad, asr, &["Login".to_string()]);
    let mut out = Vec::new();
    for c in audio.chunks(chunk.max(1)) {
        out.extend(r.push(c));
    }
    out.extend(r.finish());
    (out, r.into_asr())
}

fn run(audio: &[f32]) -> Vec<Decision> {
    run_with(&PipelineConfig::default(), audio, 320, FakeAsr::default()).0
}

fn closes(d: &[Decision]) -> Vec<(CloseWhy, u64, Option<u64>)> {
    d.iter()
        .filter_map(|d| match d {
            Decision::Close { why, cut, speech_end, .. } => Some((*why, *cut, *speech_end)),
            _ => None,
        })
        .collect()
}

/// (vad_start, onset, preroll_from, onset_why) per open.
fn opens(d: &[Decision]) -> Vec<(u64, u64, u64, String)> {
    d.iter()
        .filter_map(|d| match d {
            Decision::Open { vad_start, onset, preroll_from, onset_why, .. } => Some((*vad_start, *onset, *preroll_from, onset_why.clone())),
            _ => None,
        })
        .collect()
}

fn without_timing(d: &[Decision]) -> Vec<Decision> {
    d.iter().map(Decision::without_timing).collect()
}

#[test]
fn closes_on_silence_and_bounds_the_preroll() {
    // Speech, 900 ms pause (closes, but the next pre-roll would reach into the first utterance),
    // speech, long pause, speech until the end.
    let a = Audio::default().silence(500).tone(800, 0.2).silence(900).tone(600, 0.2).silence(1500).tone(400, 0.2).0;
    let d = run(&a);
    let c = closes(&d);
    assert_eq!(c.iter().map(|c| c.0).collect::<Vec<_>>(), [CloseWhy::Vad, CloseWhy::Vad, CloseWhy::Stop], "{d:#?}");
    // A vad close cuts `postroll_ms` after the speech end.
    assert_eq!(c[0].1, c[0].2.expect("speech end") + 200);
    let o = opens(&d);
    assert_eq!(o.len(), 3);
    // First: pre-roll clamped at 0. Second: clamped at the end of the first utterance.
    assert_eq!(o[0].2, 0);
    assert!(o[1].1 - 1000 < c[0].1);
    assert_eq!(o[1].2, c[0].1);
    // Third: a full 1 s of pre-roll.
    assert_eq!(o[2].2, o[2].1 - 1000);
    for (vad_start, onset, ..) in &o {
        assert!(onset <= vad_start);
    }
    // The stop close cuts at the end of the audio.
    assert_eq!(c[2].1, 4700);
    // Each close is followed by its final.
    let finals: Vec<_> = d.iter().filter(|d| matches!(d, Decision::Final { .. })).collect();
    assert_eq!(finals.len(), 3);
    assert!(matches!(finals[0], Decision::Final { text, .. } if text == "w1"));
    // VAD reports silence after `report_silence_ms`, before the close.
    let first_off = d.iter().position(|d| matches!(d, Decision::Vad { speaking: false, .. })).expect("vad off");
    let first_close = d.iter().position(|d| matches!(d, Decision::Close { .. })).expect("close");
    assert!(first_off < first_close);
}

#[test]
fn onset_is_found_from_the_level() {
    // Low noise, then 200 ms of soft speech the VAD does not take, then loud speech.
    let a = Audio::default().noise(1500, 0.0008).tone(200, 0.006).tone(800, 0.2).silence(1000).0;
    let d = run(&a);
    let o = opens(&d);
    assert_eq!(o.len(), 1, "{d:#?}");
    let (vad_start, onset, _, why) = &o[0];
    assert!((1690..1740).contains(vad_start), "{vad_start}");
    assert!((1480..=1510).contains(onset), "{onset} {why}");
    assert!(why.contains("before the VAD start"), "{why}");
    // The speaking decision is at the onset, not at the VAD start.
    assert!(d.iter().any(|d| matches!(d, Decision::Vad { speaking: true, at, .. } if at == onset)));
}

#[test]
fn long_speech_is_cut_at_the_quietest_spot() {
    // 5 s of speech with soft dips every 400 ms and one softer dip at 2.56 s.
    let mut a = Audio::default().silence(200);
    let mut t = 200;
    while t < 5200 {
        let dip_amp = if t == 2200 { 0.012 } else { 0.03 };
        a = a.tone(360, 0.2).tone(40, dip_amp);
        t += 400;
    }
    let a = a.silence(1000).0;
    let cfg = PipelineConfig { max_utt_ms: 3000, partial_interval_ms: 0, ..Default::default() };
    let (d, _) = run_with(&cfg, &a, 320, FakeAsr::default());
    let cut = d
        .iter()
        .find_map(|d| match d {
            Decision::Close { why: CloseWhy::Max, cut, cut_window, t, .. } => Some((*cut, *cut_window, *t)),
            _ => None,
        })
        .expect("max close");
    // Each 400 ms block is 360 ms tone + 40 ms dip: the softer dip is at 2560..2600 ms.
    assert!((2560..2600).contains(&cut.0), "{cut:?}");
    let window = cut.1.expect("cut window");
    assert_eq!(window[1], cut.2);
    assert_eq!(window[0], cut.2 - 2000);
    // The next utterance goes on at the cut, with no pre-roll.
    let o = opens(&d);
    assert_eq!((o[1].1, o[1].2), (cut.0, cut.0));
    assert_eq!(o[1].3, "continues after a max-length cut");
    // The first final ends at the cut.
    assert!(d.iter().any(|d| matches!(d, Decision::Final { utt: 1, end, .. } if *end == cut.0)));
}

#[test]
fn partials_follow_audio_time_not_chunking() {
    let a = Audio::default().silence(300).tone(2600, 0.2).silence(1200).0;
    let cfg = PipelineConfig::default();
    let (d, asr) = run_with(&cfg, &a, 320, FakeAsr::default());
    let open_t = d.iter().find_map(|d| if let Decision::Open { t, .. } = d { Some(*t) } else { None }).expect("open");
    let partial_to: Vec<u64> = d.iter().filter_map(|d| if let Decision::Partial { to, .. } = d { Some(*to) } else { None }).collect();
    assert!(partial_to.len() >= 5, "{partial_to:?}");
    for (k, to) in partial_to.iter().enumerate() {
        let due = open_t + 500 * (k as u64 + 1);
        // At the first VAD frame (32 ms) at or after the due time.
        assert!((due..due + 32).contains(to), "partial {k}: due {due}, at {to}");
    }
    // Partials + 1 final decode.
    assert_eq!(asr.calls.len(), partial_to.len() + 1);
    assert_eq!(asr.hotwords, ["Login"]);
    assert_eq!(asr.alpha, 1.0);

    // Same decisions whatever the chunk size, and run after run.
    let base = without_timing(&d);
    for chunk in [1, 7, 512, 1600, a.len()] {
        let (other, _) = run_with(&cfg, &a, chunk, FakeAsr::default());
        assert_eq!(without_timing(&other), base, "chunk {chunk}");
    }
    // No partials when the interval is 0.
    let (d, _) = run_with(&PipelineConfig { partial_interval_ms: 0, ..cfg }, &a, 320, FakeAsr::default());
    assert!(!d.iter().any(|d| matches!(d, Decision::Partial { .. })));
}

#[test]
fn word_starts_are_clamped_to_the_onset() {
    let a = Audio::default().silence(1500).tone(500, 0.2).silence(200).tone(400, 0.2).silence(1000).0;
    let (d, _) = run_with(&PipelineConfig::default(), &a, 320, FakeAsr { early_first: true, ..Default::default() });
    let onset = opens(&d)[0].1;
    let words = d.iter().find_map(|d| if let Decision::Final { words, .. } = d { Some(words.clone()) } else { None }).expect("final");
    assert_eq!(words.len(), 2, "{words:?}");
    assert_eq!(words[0].s, onset);
    assert!(words[0].clamped);
    assert!(!words[1].clamped);
    assert!(words[1].s >= 2190 && words[1].s <= 2210, "{words:?}");
}

#[test]
fn bundle_replay_without_models() {
    let a = Audio::default().silence(400).tone(700, 0.2).silence(300).tone(500, 0.2).silence(1000).0;
    let actions = vec![VoiceAction {
        t_ms: 1350.0,
        kind: "el.select".into(),
        target: Target { id: "r1".into(), label: "Login".into(), kind: "rect".into() },
        ..Default::default()
    }];
    let labels = vec![LabelRef { id: Some("r1".into()), label: "Login".into() }];
    // Short silence setting: the 300 ms pause closes the first utterance.
    let cfg = PipelineConfig { vad_silence_ms: 250, ..Default::default() };
    let out = replay::run(EnergyVad, FakeAsr::default(), &a, &cfg, replay::Vocab { labels: &labels, ..Default::default() }, &actions);
    // The final pass decodes both utterances as one piece: "w1", then "w2" (alone it was "w1").
    assert_eq!(out.timeline_md, "[00:00.4] \"w1\"\n[00:01.3] → selected rect \"Login\" (#r1)\n[00:01.4] \"w2\"");
    assert_eq!(out.decisions.iter().filter(|d| matches!(d, Decision::Close { .. })).count(), 2);
    assert!(out.decisions.iter().any(|d| matches!(d, Decision::Merge { action: 0, .. })));

    let dir = tempfile::tempdir().expect("tempdir");
    let b = Bundle {
        meta: RecordingMeta { id: "rec-test".into(), settings: cfg, labels, ..Default::default() },
        audio: Some(a),
        decisions: out.decisions.clone(),
        actions,
        timeline: Some(out.timeline_md.clone()),
    };
    bundle::write(dir.path(), &b).expect("write");
    let read = bundle::read(dir.path()).expect("read");
    let again = replay::run_bundle(EnergyVad, FakeAsr::default(), &read, Settings::Recorded).expect("replay");
    let diff = replay::diff(&read.decisions, read.timeline.as_deref().unwrap_or(""), &again);
    assert!(diff.is_same(), "{diff}");

    // Current settings (700 ms silence) keep one utterance: the diff shows it.
    let current = replay::run_bundle(EnergyVad, FakeAsr::default(), &read, Settings::Current).expect("replay");
    let diff = replay::diff(&read.decisions, read.timeline.as_deref().unwrap_or(""), &current);
    assert!(!diff.is_same());
    assert!(diff.to_string().contains("\"why\":\"vad\""), "{diff}");
}

fn passes(d: &[Decision]) -> Vec<(Vec<u32>, u64, u64, String)> {
    d.iter()
        .filter_map(|d| match d {
            Decision::Pass { utts, from, to, text, .. } => Some((utts.clone(), *from, *to, text.clone())),
            _ => None,
        })
        .collect()
}

#[test]
fn final_pass_decodes_close_utterances_as_one_piece() {
    // Three bursts, 1 s pauses: three utterances, each decoded alone as "w1".
    let a = Audio::default().silence(1500).tone(500, 0.2).silence(1000).tone(300, 0.2).silence(1000).tone(300, 0.2).silence(1000).0;
    let (d, asr) = run_with(&PipelineConfig::default(), &a, 320, FakeAsr::default());
    let finals: Vec<String> = d.iter().filter_map(|d| if let Decision::Final { text, .. } = d { Some(text.clone()) } else { None }).collect();
    assert_eq!(finals, ["w1", "w1", "w1"]);
    let p = passes(&d);
    assert_eq!(p.len(), 1, "{p:?}");
    let (utts, from, to, text) = &p[0];
    assert_eq!((utts.clone(), text.as_str()), (vec![1, 2, 3], "w1 w2 w3"));
    // From the first utterance's start (pre-roll) to the last one's end.
    let first = d.iter().find_map(|d| if let Decision::Final { utt: 1, start, .. } = d { Some(*start) } else { None });
    let last = d.iter().find_map(|d| if let Decision::Final { utt: 3, end, .. } = d { Some(*end) } else { None });
    assert_eq!((Some(*from), Some(*to)), (first, last));
    // The pass comes last, after the stop. One decode per final and one for the pass (no partials
    // are counted apart: just check the pass decoded the whole piece).
    assert!(matches!(d.last(), Some(Decision::Pass { .. })));
    assert_eq!(asr.calls.last().copied(), Some(((to - from) as usize) * SR));
    // The editor text and the timeline use the pass.
    assert_eq!(harness_voice::timeline::text_from(&d), "w1 w2 w3");
    let words: Vec<(u32, String)> = harness_voice::timeline::words_from(&d).into_iter().map(|w| (w.utt, w.w)).collect();
    assert_eq!(words, [(1, "w1".into()), (2, "w2".into()), (3, "w3".into())]);
    // Same decisions however the audio is chunked.
    let (d2, _) = run_with(&PipelineConfig::default(), &a, 4096, FakeAsr::default());
    assert_eq!(without_timing(&d), without_timing(&d2));
}

#[test]
fn final_pass_pieces_stay_under_the_max_and_can_be_off() {
    let mut a = Audio::default().silence(1500);
    for _ in 0..6 {
        a = a.tone(400, 0.2).silence(1000);
    }
    let a = a.0;
    // Pieces of at most 3.5 s: utterances are about 1.4 s apart, so 2 or 3 per piece.
    let cfg = PipelineConfig { pass_max_ms: 3500, ..Default::default() };
    let (d, _) = run_with(&cfg, &a, 320, FakeAsr::default());
    let p = passes(&d);
    let covered: Vec<u32> = p.iter().flat_map(|(u, ..)| u.clone()).collect();
    assert_eq!(covered, [1, 2, 3, 4, 5, 6], "{p:?}");
    assert!(p.len() >= 2);
    for (utts, from, to, text) in &p {
        assert!(to - from <= 3500, "{from}..{to}");
        assert_eq!(text.split(' ').count(), utts.len());
    }
    // Off: no pass, the finals stand.
    let (d, _) = run_with(&PipelineConfig { pass_max_ms: 0, ..Default::default() }, &a, 320, FakeAsr::default());
    assert!(passes(&d).is_empty());
    assert_eq!(harness_voice::timeline::text_from(&d), "w1 w1 w1 w1 w1 w1");
    // One utterance: nothing to decode again.
    let one = Audio::default().silence(1500).tone(400, 0.2).silence(1000).0;
    let (d, _) = run_with(&PipelineConfig::default(), &one, 320, FakeAsr::default());
    assert!(passes(&d).is_empty());
}

#[test]
fn final_pass_keeps_the_audio_it_needs_in_a_long_recording() {
    // 3 minutes of bursts: the segmenter drops old audio (30 s at a time) but never a piece the
    // pass still has to decode (reading dropped audio panics in debug builds).
    let mut a = Audio::default().silence(1500);
    for i in 0..120 {
        a = a.tone(300 + (i % 5) * 100, 0.2).silence(1000);
    }
    let (d, _) = run_with(&PipelineConfig::default(), &a.0, 1600, FakeAsr::default());
    let p = passes(&d);
    let covered: Vec<u32> = p.iter().flat_map(|(u, ..)| u.clone()).collect();
    assert_eq!(covered, (1..=120).collect::<Vec<_>>());
    assert!(p.iter().all(|(_, from, to, _)| to - from <= 25_000));
}

#[test]
fn an_empty_pass_keeps_the_finals() {
    let a = Audio::default().silence(1500).tone(500, 0.2).silence(1000).tone(300, 0.2).silence(1000).0;
    // Each utterance alone is under 3 s; the piece over both is longer.
    let asr = FakeAsr { empty_over: Some(3000 * SR), ..Default::default() };
    let (d, _) = run_with(&PipelineConfig::default(), &a, 320, asr);
    assert!(passes(&d).is_empty());
    assert_eq!(harness_voice::timeline::text_from(&d), "w1 w1");
}
