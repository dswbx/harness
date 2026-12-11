//! One Voice Recording while it runs, and its Voice Bundle in `voice/<recording id>/` of the
//! Session Directory (file layout and readers in `harness_voice::bundle`).
//!
//! - `recording.json` is written at the start (so a crash leaves a bundle that says what it was)
//!   and again at every change of the outcome.
//! - `audio.wav` gets the samples as they arrive. A gap is filled with silence (at most
//!   `MAX_GAP_SAMPLES`) and an overlap is dropped. The helper gets each chunk with the sample
//!   where it went here and does the same, so the file holds the samples the helper decoded.
//! - `decisions.jsonl` gets each helper decision as it arrives; at the stop the timeline's merge,
//!   label fix and filler decisions follow.
//! - `actions.jsonl` and `timeline.md` are written at the stop.
//!
//! No transcript text goes to the app's logs: only ids, counts and errors.

use std::path::{Path, PathBuf};

use harness_voice::Decision;
use harness_voice::audio::{MAX_GAP_SAMPLES, WavAppender, place_chunk, s16le_to_i16, samples_to_ms};
use harness_voice::bundle::{self as files, Outcome, OutcomeState, RecordingMeta};
use harness_voice::timeline::{self, LabelRef, Target};
use parking_lot::Mutex;
use tokio::sync::oneshot;

use crate::api::{VOICE_ITEM_CHARS, VOICE_TURN_ITEMS, VoiceAction, VoiceItemKind, VoiceLive, VoiceTimelineItem, VoiceTurnTimeline};

/// Receives the live text of a recording; returns `false` when nobody listens anymore.
pub type VoiceSink = Box<dyn Fn(&VoiceLive) -> bool + Send + Sync>;

/// `voice/` in a Session Directory.
pub const DIR: &str = "voice";

/// The folder of a recording. `id` must be valid (`valid_id`).
pub fn bundle_dir(session_dir: &Path, id: &str) -> PathBuf {
    session_dir.join(DIR).join(id)
}

/// A new recording id: `rec_<uuid v7>`.
pub fn new_id() -> String {
    format!("rec_{}", uuid::Uuid::now_v7().simple())
}

/// Whether `id` can name a bundle folder (no path parts).
pub fn valid_id(id: &str) -> bool {
    id.len() <= 64 && id.starts_with("rec_") && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// What the live channel gets for a decision. Speech start and stop, partials, finals and errors.
pub fn live_of(d: &Decision) -> Option<VoiceLive> {
    match d {
        Decision::Vad { at, speaking, .. } => Some(VoiceLive::Vad { speaking: *speaking, t_ms: *at }),
        Decision::Partial { utt, text, .. } => Some(VoiceLive::Partial { utt: *utt, text: text.clone() }),
        Decision::Final { utt, text, .. } => Some(VoiceLive::Final { utt: *utt, text: text.clone() }),
        Decision::Error { msg, .. } => Some(VoiceLive::Error { message: msg.clone() }),
        _ => None,
    }
}

/// The text of all finals, for the editor.
pub fn text_of(decisions: &[Decision]) -> String {
    let parts: Vec<&str> = decisions
        .iter()
        .filter_map(|d| match d {
            Decision::Final { text, .. } => Some(text.trim()),
            _ => None,
        })
        .filter(|t| !t.is_empty())
        .collect();
    parts.join(" ")
}

pub fn now_ms() -> u64 {
    u64::try_from(crate::log::now_ms()).unwrap_or(0)
}

/// An action as `harness_voice` stores it.
pub fn to_voice_action(a: VoiceAction) -> timeline::VoiceAction {
    timeline::VoiceAction {
        t_ms: a.t_ms,
        end_ms: a.end_ms,
        kind: a.kind,
        target: Target { id: a.target.id, label: a.target.label, kind: a.target.kind },
        detail: a.detail,
        text: a.text,
        perf_ms: a.perf_ms,
    }
}

/// The timeline's lines as the API gives them.
pub fn to_items(lines: &[timeline::Line]) -> Vec<VoiceTimelineItem> {
    lines
        .iter()
        .map(|l| VoiceTimelineItem {
            t_ms: l.t_ms,
            kind: if l.action.is_some() { VoiceItemKind::Action } else { VoiceItemKind::Speech },
            text: l.shown.clone(),
            action_kind: l.action_kind.clone(),
            action: l.action.and_then(|i| u32::try_from(i).ok()),
        })
        .collect()
}

/// A sent recording for `TurnStarted.voice_timelines`: counts and the lines, capped
/// (`VOICE_TURN_ITEMS` rows, `VOICE_ITEM_CHARS` characters each).
pub fn turn_timeline(id: &str, duration_ms: Option<u64>, lines: &[timeline::Line]) -> VoiceTurnTimeline {
    let mut items = to_items(lines);
    let words = items.iter().filter(|i| i.kind == VoiceItemKind::Speech).map(|i| i.text.split_whitespace().count()).sum::<usize>();
    let actions = items.iter().filter(|i| i.kind == VoiceItemKind::Action).count();
    let more = items.len().saturating_sub(VOICE_TURN_ITEMS);
    items.truncate(VOICE_TURN_ITEMS);
    for i in &mut items {
        if i.text.chars().count() > VOICE_ITEM_CHARS {
            i.text = i.text.chars().take(VOICE_ITEM_CHARS - 1).chain(['…']).collect();
        }
    }
    let n = |x: usize| u32::try_from(x).unwrap_or(u32::MAX);
    VoiceTurnTimeline { recording_id: id.to_owned(), duration_ms, words: n(words), actions: n(actions), items, more: n(more) }
}

/// What a prompt sends of a stopped recording: the Markdown the Agent gets (`timeline.md` as
/// written) and the row for the log.
pub fn for_prompt(dir: &Path, id: &str) -> anyhow::Result<(String, VoiceTurnTimeline)> {
    let stored = files::read_timeline(dir)?.ok_or_else(|| crate::error::conflict(format!("voice recording {id} has no timeline (it was not stopped)")))?;
    let meta = files::read_meta(dir).map_err(|e| io(e, "recording.json"))?;
    let decisions = files::read_decisions(dir).map_err(|e| io(e, "decisions.jsonl"))?;
    let actions = files::read_actions(dir).map_err(|e| io(e, "actions.jsonl"))?;
    let t = timeline::build(&decisions, &actions, &meta.labels);
    Ok((stored, turn_timeline(id, meta.duration_ms, &t.lines)))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Recording,
    Stopping,
    Ended,
}

struct Inner {
    meta: RecordingMeta,
    wav: Option<WavAppender>,
    /// Index of the next sample `audio.wav` expects.
    next_sample: u64,
    decisions: Vec<Decision>,
    phase: Phase,
    /// Why the helper cannot finish this recording (it exited, the models did not load).
    broken: Option<String>,
    sink: Option<VoiceSink>,
    last_error: Option<String>,
    /// Waits for `Stopped` (the duration) or a failure.
    stopped: Option<oneshot::Sender<Result<u64, String>>>,
}

/// What `stop` produced.
#[derive(Debug, Clone, PartialEq)]
pub struct Stopped {
    pub text: String,
    /// The lines of `timeline.md`.
    pub items: Vec<VoiceTimelineItem>,
    pub duration_ms: u64,
    pub utterances: u32,
    pub words: u32,
    pub actions: u32,
}

/// One recording that runs (or is being stopped).
pub struct Recording {
    pub id: String,
    pub session_id: String,
    pub dir: PathBuf,
    inner: Mutex<Inner>,
}

fn io(e: std::io::Error, what: &str) -> anyhow::Error {
    anyhow::anyhow!("voice bundle {what}: {e}")
}

impl Recording {
    /// Makes the bundle folder, `audio.wav` and `recording.json`.
    pub fn create(dir: PathBuf, session_id: &str, meta: RecordingMeta, sink: VoiceSink) -> anyhow::Result<Self> {
        std::fs::create_dir_all(&dir).map_err(|e| io(e, "folder"))?;
        let id = meta.id.clone();
        let wav = WavAppender::create(&files::audio_path(&dir)).map_err(|e| io(e, "audio.wav"))?;
        files::write_meta(&dir, &meta).map_err(|e| io(e, "recording.json"))?;
        let inner = Inner {
            meta,
            wav: Some(wav),
            next_sample: 0,
            decisions: Vec::new(),
            phase: Phase::Recording,
            broken: None,
            sink: Some(sink),
            last_error: None,
            stopped: None,
        };
        Ok(Self { id, session_id: session_id.to_owned(), dir, inner: Mutex::new(inner) })
    }

    fn live(s: &mut Inner, l: &VoiceLive) {
        if let Some(sink) = &s.sink
            && !sink(l)
        {
            s.sink = None;
        }
    }

    /// Appends audio to `audio.wav`: s16le bytes that say they start at sample `first_sample`.
    /// A gap is filled with silence and an overlap dropped. A gap longer than `MAX_GAP_SAMPLES`
    /// (a bad `first_sample`) is cut to that, and `decisions.jsonl` notes it. `send` gets the
    /// sample where the chunk went, under the same lock: the helper gets the chunks in this order
    /// and places them the same way, so it decodes what `audio.wav` holds.
    pub fn append_audio(&self, first_sample: u64, pcm: &[u8], send: impl FnOnce(u64) -> anyhow::Result<()>) -> anyhow::Result<()> {
        let mut s = self.inner.lock();
        anyhow::ensure!(s.phase == Phase::Recording, crate::error::conflict(format!("recording {} is not running", self.id)));
        let next = s.next_sample;
        let at = place_chunk(next, first_sample);
        if at < first_sample {
            let t = samples_to_ms(usize::try_from(next).unwrap_or(usize::MAX));
            let why = format!("audio said it starts at sample {first_sample}, expected {next}: put after {MAX_GAP_SAMPLES} samples of silence");
            tracing::warn!(recording = self.id, "voice {why}");
            self.record(&mut s, Decision::host_error(t, &why));
        }
        let mut samples = s16le_to_i16(pcm);
        let Some(wav) = s.wav.as_mut() else { anyhow::bail!("recording {} has no audio file", self.id) };
        if at > next {
            // At most `MAX_GAP_SAMPLES`.
            let gap = usize::try_from(at - next).unwrap_or(usize::MAX);
            wav.append_i16(&vec![0; gap]).map_err(|e| io(e, "audio.wav"))?;
        } else if at < next {
            let overlap = usize::try_from(next - at).unwrap_or(usize::MAX).min(samples.len());
            samples.drain(..overlap);
        }
        wav.append_i16(&samples).map_err(|e| io(e, "audio.wav"))?;
        s.next_sample = wav.samples();
        send(at)
    }

    /// An event from the helper for this recording.
    pub fn on_helper(&self, e: super::helper::HelperEvent) {
        use super::helper::HelperEvent;
        let mut s = self.inner.lock();
        match e {
            HelperEvent::Decision(d) => {
                if let Decision::Error { t, msg } = &d {
                    // Errors of the pipeline name the step (`final utt 2: ...`), never the words.
                    tracing::warn!(recording = self.id, t_ms = t, "voice pipeline error: {msg}");
                }
                self.record(&mut s, d);
            }
            HelperEvent::Error(message) => {
                // Stop answers no recording the helper does not know: fail the stop now.
                if s.phase == Phase::Stopping
                    && let Some(tx) = s.stopped.take()
                {
                    let _ = tx.send(Err(message.clone()));
                }
                if message.contains("unknown recording") || message.contains("models not loaded") || message.starts_with("start:") {
                    s.broken.get_or_insert_with(|| message.clone());
                }
                if s.last_error.as_ref() != Some(&message) {
                    s.last_error = Some(message.clone());
                    let t = samples_to_ms(usize::try_from(s.next_sample).unwrap_or(usize::MAX));
                    self.record(&mut s, Decision::host_error(t, &message));
                    Self::live(&mut s, &VoiceLive::Error { message });
                }
            }
            HelperEvent::Stopped { duration_ms } => {
                if let Some(tx) = s.stopped.take() {
                    let _ = tx.send(Ok(duration_ms));
                }
            }
            HelperEvent::Exited(why) => {
                if s.broken.is_none() && s.phase != Phase::Ended {
                    let t = samples_to_ms(usize::try_from(s.next_sample).unwrap_or(usize::MAX));
                    self.record(&mut s, Decision::host_error(t, &why));
                }
                s.broken.get_or_insert_with(|| why.clone());
                if let Some(tx) = s.stopped.take() {
                    let _ = tx.send(Err(why.clone()));
                }
                Self::live(&mut s, &VoiceLive::Error { message: why });
            }
        }
    }

    /// Adds a decision: to `decisions.jsonl`, to the live channel, and to the list the timeline
    /// is built from.
    fn record(&self, s: &mut Inner, d: Decision) {
        if let Err(e) = files::append_decisions(&self.dir, std::slice::from_ref(&d)) {
            tracing::warn!(recording = self.id, "writing decisions.jsonl: {e}");
        }
        if !d.is_host_error()
            && let Some(l) = live_of(&d)
        {
            Self::live(s, &l);
        }
        s.decisions.push(d);
    }

    /// Changes `recording.json` in memory; the next write (stop, end) keeps it.
    pub fn update_meta(&self, f: impl FnOnce(&mut RecordingMeta)) {
        f(&mut self.inner.lock().meta);
    }

    /// Starts stopping: returns a receiver for the helper's `Stopped`, or (inner `Err`) the
    /// reason the helper cannot finish. No audio is taken after this. Fails with a conflict when
    /// a stop runs already or the recording ended: that changes nothing.
    pub fn begin_stop(&self) -> anyhow::Result<Result<oneshot::Receiver<Result<u64, String>>, String>> {
        let mut s = self.inner.lock();
        anyhow::ensure!(
            s.phase == Phase::Recording,
            crate::error::conflict(format!("voice recording {} is {}", self.id, if s.phase == Phase::Stopping { "already stopping" } else { "not running" }))
        );
        s.phase = Phase::Stopping;
        if let Some(why) = &s.broken {
            return Ok(Err(why.clone()));
        }
        let (tx, rx) = oneshot::channel();
        s.stopped = Some(tx);
        Ok(Ok(rx))
    }

    /// Closes `audio.wav` and notes its size.
    fn finish_audio(&self, s: &mut Inner) {
        if let Some(wav) = s.wav.take()
            && let Err(e) = wav.finish()
        {
            tracing::warn!(recording = self.id, "closing audio.wav: {e}");
        }
        s.meta.audio.bytes = std::fs::metadata(files::audio_path(&self.dir)).ok().map(|m| m.len());
    }

    /// Ends the recording with `state` (cancelled, discarded, failed): closes the audio and writes
    /// `recording.json`. The live channel hears nothing more.
    pub fn end(&self, state: OutcomeState, error: Option<String>) {
        let mut s = self.inner.lock();
        if s.phase == Phase::Ended {
            return;
        }
        s.phase = Phase::Ended;
        s.sink = None;
        if let Some(tx) = s.stopped.take() {
            let _ = tx.send(Err("the recording was ended".into()));
        }
        self.finish_audio(&mut s);
        s.meta.duration_ms = Some(samples_to_ms(usize::try_from(s.next_sample).unwrap_or(usize::MAX)));
        s.meta.outcome = Some(Outcome { error, ..Outcome::new(state, now_ms()) });
        if let Err(e) = files::write_meta(&self.dir, &s.meta) {
            tracing::warn!(recording = self.id, "writing recording.json: {e}");
        }
    }

    /// After `Stopped`: merges words and actions, writes the rest of the bundle. `update` fills
    /// in what is known only now (models, clock). The outcome stays open. Fails (a conflict) when
    /// the recording ended meanwhile (cancel, discard, a reload): its bundle keeps that outcome.
    pub fn finish(&self, duration_ms: u64, actions: Vec<VoiceAction>, update: impl FnOnce(&mut RecordingMeta)) -> anyhow::Result<Stopped> {
        let mut s = self.inner.lock();
        anyhow::ensure!(s.phase != Phase::Ended, crate::error::conflict(format!("voice recording {} was ended while it stopped", self.id)));
        s.phase = Phase::Ended;
        s.sink = None;
        self.finish_audio(&mut s);
        let actions: Vec<timeline::VoiceAction> = actions.into_iter().map(to_voice_action).collect();
        let labels: Vec<LabelRef> = s.meta.labels.clone();
        let t = timeline::build(&s.decisions, &actions, &labels);
        files::append_decisions(&self.dir, &t.decisions).map_err(|e| io(e, "decisions.jsonl"))?;
        files::write_actions(&self.dir, &actions).map_err(|e| io(e, "actions.jsonl"))?;
        files::write_timeline(&self.dir, &t.markdown).map_err(|e| io(e, "timeline.md"))?;
        s.meta.duration_ms = Some(duration_ms);
        update(&mut s.meta);
        files::write_meta(&self.dir, &s.meta).map_err(|e| io(e, "recording.json"))?;
        let words = timeline::words_from(&s.decisions);
        Ok(Stopped {
            text: text_of(&s.decisions),
            items: to_items(&t.lines),
            duration_ms,
            utterances: s.decisions.iter().filter(|d| matches!(d, Decision::Final { .. })).count() as u32,
            words: words.len() as u32,
            actions: actions.len() as u32,
        })
    }
}

/// Sets the outcome of a bundle that no longer runs. `Sent` wins over later changes: a
/// recording sent with a Turn stays sent.
pub fn set_outcome(dir: &Path, outcome: Outcome) -> anyhow::Result<()> {
    let mut meta = files::read_meta(dir).map_err(|e| io(e, "recording.json"))?;
    if meta.outcome.as_ref().is_some_and(|o| o.state == OutcomeState::Sent) && outcome.state != OutcomeState::Sent {
        return Ok(());
    }
    meta.outcome = Some(outcome);
    files::write_meta(dir, &meta).map_err(|e| io(e, "recording.json"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::VoiceTarget;
    use harness_voice::decision::{CloseWhy, FinalWord};
    use std::sync::Arc;

    fn sink() -> (Arc<Mutex<Vec<VoiceLive>>>, VoiceSink) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let s = seen.clone();
        (
            seen,
            Box::new(move |l: &VoiceLive| {
                s.lock().push(l.clone());
                true
            }),
        )
    }

    fn meta(id: &str) -> RecordingMeta {
        RecordingMeta {
            v: files::RECORDING_VERSION,
            id: id.into(),
            session_id: Some("s-1".into()),
            surface: Some("chat".into()),
            labels: vec![LabelRef { id: Some("r1".into()), label: "Login".into() }],
            ..Default::default()
        }
    }

    fn pcm(samples: &[i16]) -> Vec<u8> {
        samples.iter().flat_map(|v| v.to_le_bytes()).collect()
    }

    fn final_(utt: u32, text: &str, words: &[(&str, u64)]) -> Decision {
        Decision::Final {
            utt,
            t: 0,
            start: 0,
            end: 0,
            decode_ms: 3,
            text: text.into(),
            words: words.iter().map(|(w, s)| FinalWord { w: (*w).into(), s: *s, e: s + 200, clamped: false }).collect(),
        }
    }

    #[test]
    fn a_recording_writes_a_complete_bundle() {
        use super::super::helper::HelperEvent;
        let tmp = tempfile::tempdir().unwrap();
        let dir = bundle_dir(tmp.path(), "rec_1");
        let (seen, sink) = sink();
        let r = Recording::create(dir.clone(), "s-1", meta("rec_1"), sink).unwrap();
        assert_eq!(r.id, "rec_1");
        assert!(files::read_meta(&dir).unwrap().outcome.is_none());
        // 100 samples, a gap of 50, then 100 with an overlap of 20.
        let sent = Mutex::new(Vec::new());
        let send = |at: u64| -> anyhow::Result<()> {
            sent.lock().push(at);
            Ok(())
        };
        r.append_audio(0, &pcm(&[7; 100]), send).unwrap();
        r.append_audio(150, &pcm(&[8; 100]), send).unwrap();
        r.append_audio(230, &pcm(&[9; 100]), send).unwrap();
        assert_eq!(*sent.lock(), [0, 150, 230], "the helper gets the same starts");
        r.on_helper(HelperEvent::Decision(Decision::Vad { t: 10, at: 5, speaking: true, p: 0.9 }));
        r.on_helper(HelperEvent::Decision(Decision::Partial { utt: 1, t: 20, from: 0, to: 20, decode_ms: 1, text: "make".into() }));
        r.on_helper(HelperEvent::Decision(Decision::Close { utt: 1, t: 30, why: CloseWhy::Stop, speech_end: None, silence_ms: 0, cut: 30, cut_window: None }));
        r.on_helper(HelperEvent::Decision(final_(1, "make this bigger", &[("make", 0), ("this", 300), ("bigger", 600)])));
        r.on_helper(HelperEvent::Error("bad pcm: x".into()));
        r.on_helper(HelperEvent::Error("bad pcm: x".into()));
        let rx = r.begin_stop().unwrap().unwrap();
        assert!(r.append_audio(330, &pcm(&[1]), |_| Ok(())).is_err(), "no audio after stop");
        assert!(r.begin_stop().is_err(), "a second stop is refused");
        r.on_helper(HelperEvent::Stopped { duration_ms: 21 });
        assert_eq!(rx.blocking_recv().unwrap(), Ok(21));
        let action = VoiceAction {
            t_ms: 400.0,
            end_ms: None,
            kind: "el.select".into(),
            target: VoiceTarget { id: "r1".into(), label: "Login".into(), kind: "rect".into() },
            detail: serde_json::Value::Null,
            text: None,
            perf_ms: Some(1234.5),
        };
        let out = r.finish(21, vec![action], |m| m.clock = serde_json::json!({ "method": "output-timestamp" })).unwrap();
        assert_eq!(out.text, "make this bigger");
        assert_eq!((out.utterances, out.words, out.actions), (1, 3, 1));
        assert!(out.items.iter().any(|i| i.text.contains("Login")), "{:?}", out.items);

        let live = seen.lock().clone();
        assert_eq!(live[0], VoiceLive::Vad { speaking: true, t_ms: 5 });
        assert_eq!(live[1], VoiceLive::Partial { utt: 1, text: "make".into() });
        assert!(matches!(&live[2], VoiceLive::Final { utt: 1, text, .. } if text == "make this bigger"));
        assert_eq!(live.iter().filter(|l| matches!(l, VoiceLive::Error { .. })).count(), 1, "the same error once");

        let b = files::read(&dir).unwrap();
        let audio = b.audio.unwrap();
        assert_eq!(audio.len(), 100 + 50 + 100 + 80);
        assert_eq!(audio[100], 0.0);
        assert_eq!(b.decisions.len(), 4 + 1 + 1, "helper decisions, the helper error once, then the merge");
        assert_eq!(b.decisions[4], Decision::host_error(21, "bad pcm: x"), "at the audio time it came (330 samples)");
        assert!(matches!(b.decisions.last(), Some(Decision::Merge { action: 0, .. })));
        assert_eq!(b.actions.len(), 1);
        assert!(b.timeline.is_some_and(|t| t.contains("Login") && t.contains("bigger")));
        assert_eq!(b.meta.duration_ms, Some(21));
        assert_eq!(b.meta.audio.bytes, Some(44 + 2 * 330));
        assert_eq!(b.meta.clock["method"], "output-timestamp");
        assert!(b.meta.outcome.is_none(), "open until sent or discarded");
    }

    #[test]
    fn a_gap_is_capped_and_the_helper_gets_where_the_chunk_went() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = bundle_dir(tmp.path(), "rec_g");
        let r = Recording::create(dir.clone(), "s-1", meta("rec_g"), sink().1).unwrap();
        let sent = Mutex::new(Vec::new());
        let send = |at: u64| -> anyhow::Result<()> {
            sent.lock().push(at);
            Ok(())
        };
        r.append_audio(0, &pcm(&[5; 1600]), send).unwrap();
        // A big gap (30 s) is filled as it is.
        r.append_audio(16_000 * 31, &pcm(&[6; 10]), send).unwrap();
        // An absurd start goes right after 60 s of silence, and later chunks follow it.
        let next = 16_000 * 31 + 10;
        r.append_audio(u64::MAX - 3, &pcm(&[7; 10]), send).unwrap();
        r.append_audio(next + MAX_GAP_SAMPLES + 10, &pcm(&[8; 10]), send).unwrap();
        assert_eq!(*sent.lock(), [0, 16_000 * 31, next + MAX_GAP_SAMPLES, next + MAX_GAP_SAMPLES + 10]);
        r.end(OutcomeState::Cancelled, None);
        let b = files::read(&dir).unwrap();
        let audio = b.audio.unwrap();
        let want = usize::try_from(next + MAX_GAP_SAMPLES).unwrap() + 20;
        assert_eq!(audio.len(), want);
        assert_eq!((audio[1600], audio[16_000 * 31]), (0.0, 6.0 / 32768.0));
        assert_eq!(audio[want - 20..want - 10], [7.0 / 32768.0; 10]);
        assert_eq!(audio[want - 10..], [8.0 / 32768.0; 10]);
        assert!(matches!(&b.decisions[..], [d] if d.is_host_error() && format!("{d:?}").contains(&(u64::MAX - 3).to_string())), "{:?}", b.decisions);
    }

    #[test]
    fn a_recording_ended_while_it_stops_does_not_finish() {
        use super::super::helper::HelperEvent;
        let tmp = tempfile::tempdir().unwrap();
        let dir = bundle_dir(tmp.path(), "rec_e");
        let r = Recording::create(dir.clone(), "s-1", meta("rec_e"), sink().1).unwrap();
        let rx = r.begin_stop().unwrap().unwrap();
        r.on_helper(HelperEvent::Decision(final_(1, "made up", &[("made", 0), ("up", 300)])));
        r.on_helper(HelperEvent::Stopped { duration_ms: 500 });
        assert_eq!(rx.blocking_recv().unwrap(), Ok(500));
        // A cancel comes after `Stopped`, before the stop writes the bundle.
        r.end(OutcomeState::Cancelled, None);
        assert!(r.finish(500, vec![], |_| {}).is_err());
        let b = files::read(&dir).unwrap();
        assert_eq!(b.meta.outcome.map(|o| o.state), Some(OutcomeState::Cancelled));
        assert_eq!((b.timeline, b.actions.len()), (None, 0), "no timeline in a cancelled bundle");
    }

    #[test]
    fn a_turn_timeline_is_capped_and_counts_what_the_agent_got() {
        let line = |i: usize| timeline::Line {
            t_ms: i as u64,
            text: if i.is_multiple_of(2) { "one two".into() } else { "x".repeat(VOICE_ITEM_CHARS + 5) },
            shown: if i.is_multiple_of(2) { "one two".into() } else { "x".repeat(VOICE_ITEM_CHARS + 5) },
            action: (i % 2 == 1).then_some(i),
            action_kind: (i % 2 == 1).then(|| "el.select".into()),
        };
        let lines: Vec<timeline::Line> = (0..VOICE_TURN_ITEMS + 3).map(line).collect();
        let t = turn_timeline("rec_1", Some(5), &lines);
        assert_eq!(t.items.len(), VOICE_TURN_ITEMS);
        assert_eq!(t.more, 3);
        assert_eq!((t.words, t.actions), (2 * (VOICE_TURN_ITEMS as u32 + 4) / 2, (VOICE_TURN_ITEMS as u32 + 2) / 2));
        assert_eq!(t.items[1].text.chars().count(), VOICE_ITEM_CHARS);
        assert!(t.items[1].text.ends_with('…'));
        assert_eq!((t.items[1].kind, t.items[1].action), (VoiceItemKind::Action, Some(1)));
    }

    #[test]
    fn outcomes_and_ids() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = bundle_dir(tmp.path(), "rec_2");
        let r = Recording::create(dir.clone(), "s-1", meta("rec_2"), sink().1).unwrap();
        r.append_audio(0, &pcm(&[1; 1600]), |_| Ok(())).unwrap();
        r.end(OutcomeState::Cancelled, None);
        let m = files::read_meta(&dir).unwrap();
        assert_eq!(m.outcome.as_ref().map(|o| o.state), Some(OutcomeState::Cancelled));
        assert_eq!(m.duration_ms, Some(100));
        assert!(files::read_audio(&dir).unwrap().is_some_and(|a| a.len() == 1600));
        // Ending twice keeps the first outcome.
        r.end(OutcomeState::Failed, Some("x".into()));
        assert_eq!(files::read_meta(&dir).unwrap().outcome.map(|o| o.state), Some(OutcomeState::Cancelled));

        set_outcome(&dir, Outcome { turn_id: Some("t1".into()), seq: Some(9), ..Outcome::new(OutcomeState::Sent, 1) }).unwrap();
        set_outcome(&dir, Outcome::new(OutcomeState::Discarded, 2)).unwrap();
        let o = files::read_meta(&dir).unwrap().outcome.unwrap();
        assert_eq!((o.state, o.turn_id.as_deref(), o.seq), (OutcomeState::Sent, Some("t1"), Some(9)), "sent stays sent");

        // A helper that exits fails the stop.
        let dir = bundle_dir(tmp.path(), "rec_3");
        let r = Recording::create(dir, "s-1", meta("rec_3"), sink().1).unwrap();
        r.on_helper(super::super::helper::HelperEvent::Exited("the voice helper exited".into()));
        assert_eq!(r.begin_stop().unwrap().unwrap_err(), "the voice helper exited");
        // The exit is in decisions.jsonl, and the models the helper had loaded are in recording.json.
        r.update_meta(|m| m.runtime.threads = Some(4));
        r.end(OutcomeState::Failed, Some("the voice helper exited".into()));
        let b = files::read(&bundle_dir(tmp.path(), "rec_3")).unwrap();
        assert_eq!(b.decisions, vec![Decision::host_error(0, "the voice helper exited")]);
        assert_eq!(b.meta.runtime.threads, Some(4));

        assert!(valid_id(&new_id()));
        for bad in ["rec_../x", "x_1", "rec_a/b", "", "rec_ä"] {
            assert!(!valid_id(bad), "{bad}");
        }
        assert_eq!(text_of(&[final_(1, " a ", &[]), final_(2, "", &[]), final_(3, "b", &[])]), "a b");
    }
}
