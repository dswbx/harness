//! Async driver for one recording. Transport-free: audio in through a channel, events out
//! through a channel. Used by the WebSocket handler and the `stream` CLI.

use crate::audio::{samples_to_ms as ms, write_wav_i16};
use crate::lang::{self, LangInfo, Segment};
use crate::models::{Decoded, Models, TDT_NAME, Word};
use crate::pipeline::{EndReason, SegConfig, SegEvent, Segmenter, UttSpan};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct StartOpts {
    pub sample_rate: u32,
    pub source: String,
    pub partial_interval_ms: u64,
    pub vad_silence_ms: u64,
    pub hotwords: Vec<String>,
    pub hotword_alpha: f32,
}

impl Default for StartOpts {
    fn default() -> Self {
        Self { sample_rate: 16_000, source: "mic".into(), partial_interval_ms: 500, vad_silence_ms: 700, hotwords: vec![], hotword_alpha: 1.5 }
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(tag = "type", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum Event {
    Ready {
        tdt: &'static str,
        eou: bool,
        vad: &'static str,
    },
    Vad {
        speaking: bool,
        t_ms: f64,
    },
    Partial {
        utt: u32,
        start_ms: f64,
        text: String,
        words: Vec<Word>,
        decode_ms: f64,
        audio_ms: f64,
    },
    Eou {
        t_ms: f64,
        source: &'static str,
        text: String,
    },
    Final {
        utt: u32,
        start_ms: f64,
        end_ms: f64,
        text: String,
        words: Vec<Word>,
        lang: Option<LangInfo>,
        segments: Vec<Segment>,
        decode_ms: f64,
        end_reason: EndReason,
        // Extra fields (not in SPEC) for comparing end detection:
        audio_ms: f64,
        vad_end_ms: Option<f64>,
        eou_ms: Option<f64>,
        closed_at_ms: f64,
    },
    Stopped {
        id: String,
        total_ms: f64,
        wav: String,
    },
    Error {
        message: String,
    },
}

impl Event {
    pub fn ready(m: &Models) -> Self {
        Event::Ready { tdt: TDT_NAME, eou: m.eou.is_some(), vad: m.vad_name() }
    }
    pub fn json(&self) -> String {
        serde_json::to_string(self).unwrap_or_default()
    }
}

pub enum Input {
    Audio(Vec<f32>),
    Stop,
}

pub struct SessionCfg {
    pub opts: StartOpts,
    /// Wall-clock speed of the input (CLI `--speed`); scales the partial timer.
    pub speed: f64,
    /// Where to save `<id>.wav` / `<id>.json`; None = don't save.
    pub save_dir: Option<PathBuf>,
}

enum Job {
    Partial { utt: u32, start: usize, speech_start: usize },
    Final(UttSpan),
}

struct Done {
    job: Job,
    result: anyhow::Result<Decoded>,
}

pub async fn run(models: Arc<Models>, cfg: SessionCfg, mut rx: UnboundedReceiver<Input>, out: UnboundedSender<Event>) {
    let opts = cfg.opts.clone();
    let mut log: Vec<serde_json::Value> = Vec::new();
    let mut emit = |e: Event| {
        if let Ok(v) = serde_json::to_value(&e) {
            log.push(v);
        }
        let _ = out.send(e);
    };
    if opts.sample_rate != 16_000 {
        emit(Event::Error { message: format!("sampleRate must be 16000, got {}", opts.sample_rate) });
    }

    let mut seg = Segmenter::new(&models, SegConfig { vad_silence_ms: opts.vad_silence_ms as f64 });
    let (dtx, mut drx) = unbounded_channel::<Done>();
    let mut finals: VecDeque<UttSpan> = VecDeque::new();
    let mut busy = false;
    let mut last_partial: (u32, usize) = (0, 0);
    let tick_ms = (opts.partial_interval_ms.max(50) as f64 / cfg.speed.max(0.01)).max(5.0);
    let mut ticker = tokio::time::interval(Duration::from_secs_f64(tick_ms / 1000.0));
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut stopping = false;
    let mut partials_skipped_busy = 0u32;

    let start_job = |job: Job, audio: Vec<f32>, dtx: UnboundedSender<Done>| {
        let models = models.clone();
        let hot = opts.hotwords.clone();
        let alpha = opts.hotword_alpha;
        tokio::spawn(async move {
            let result = tokio::task::spawn_blocking(move || {
                let mut tdt = models.tdt.lock().map_err(|_| anyhow::anyhow!("tdt lock poisoned"))?;
                tdt.set_hotwords(&hot, alpha);
                tdt.decode(&audio)
            })
            .await
            .unwrap_or_else(|e| Err(anyhow::anyhow!("decode task: {e}")));
            let _ = dtx.send(Done { job, result });
        });
    };

    loop {
        let mut seg_events = Vec::new();
        tokio::select! {
            inp = rx.recv(), if !stopping => match inp {
                Some(Input::Audio(s)) => seg_events = tokio::task::block_in_place(|| seg.push(&s)),
                Some(Input::Stop) | None => {
                    seg_events = seg.finish();
                    stopping = true;
                }
            },
            _ = ticker.tick(), if !stopping => {
                if let Some((id, start, speech_start)) = seg.open_utt() {
                    let len = seg.audio().len();
                    let fresh = last_partial != (id, len) && len.saturating_sub(start) >= 16 * 300;
                    if fresh && (busy || !finals.is_empty()) {
                        partials_skipped_busy += 1;
                    } else if fresh {
                        last_partial = (id, len);
                        busy = true;
                        start_job(Job::Partial { utt: id, start, speech_start }, seg.audio()[start..len].to_vec(), dtx.clone());
                    }
                }
            },
            Some(done) = drx.recv() => {
                busy = false;
                match done.job {
                    Job::Partial { utt, start, speech_start } => match done.result {
                        Ok(d) => {
                            eprintln!("[tdt] partial utt={utt} audio={}ms decode={}ms rtf={:.3}", d.audio_ms, d.decode_ms, d.rtf());
                            let start_ms = ms(start).round();
                            emit(Event::Partial { utt, start_ms, words: d.words_at(start_ms, ms(speech_start)), text: d.text, decode_ms: d.decode_ms, audio_ms: d.audio_ms });
                        }
                        Err(e) => emit(Event::Error { message: format!("partial utt={utt}: {e:#}") }),
                    },
                    Job::Final(span) => {
                        let start_ms = ms(span.start).round();
                        let d = done.result.unwrap_or_else(|e| {
                            emit(Event::Error { message: format!("final utt={}: {e:#}", span.id) });
                            Decoded { text: String::new(), words: vec![], decode_ms: 0.0, audio_ms: ms(span.end - span.start) }
                        });
                        eprintln!(
                            "[tdt] final   utt={} audio={}ms decode={}ms rtf={:.3} reason={:?} text={:?}",
                            span.id, d.audio_ms, d.decode_ms, d.rtf(), span.reason, d.text
                        );
                        emit(Event::Final {
                            utt: span.id,
                            start_ms,
                            end_ms: ms(span.end).round(),
                            lang: lang::detect(&d.text),
                            segments: lang::segments(&d.text),
                            words: d.words_at(start_ms, ms(span.speech_start)),
                            text: d.text,
                            decode_ms: d.decode_ms,
                            end_reason: span.reason,
                            audio_ms: d.audio_ms,
                            vad_end_ms: span.vad_end_ms.map(f64::round),
                            eou_ms: span.eou_ms.map(f64::round),
                            closed_at_ms: span.closed_at_ms.round(),
                        });
                    }
                }
            },
        }

        for e in seg_events {
            match e {
                SegEvent::Vad { speaking, t_ms } => emit(Event::Vad { speaking, t_ms: t_ms.round() }),
                SegEvent::Eou { t_ms, text } => emit(Event::Eou { t_ms: t_ms.round(), source: "eou-model", text }),
                SegEvent::Closed(span) => finals.push_back(span),
            }
        }
        // Finals take priority over partials.
        if !busy && let Some(span) = finals.pop_front() {
            busy = true;
            let audio = seg.audio()[span.start..span.end].to_vec();
            start_job(Job::Final(span), audio, dtx.clone());
        }
        if stopping && !busy && finals.is_empty() {
            break;
        }
    }

    let total_ms = ms(seg.audio().len()).round();
    let (vad_ms, vad_frames) = seg.vad_stats();
    eprintln!(
        "[session] done: audio={total_ms}ms vad={:.2}ms/frame eou={:.1}ms/chunk partials skipped (busy)={partials_skipped_busy}",
        vad_ms / vad_frames.max(1) as f64,
        seg.eou_total_ms / seg.eou_chunks.max(1) as f64
    );

    let id = format!("rec-{}", SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0));
    let mut wav = String::new();
    // A tap on Record with no audio: nothing worth saving.
    let save_dir = cfg.save_dir.as_ref().filter(|_| !seg.audio().is_empty());
    if let Some(dir) = save_dir {
        let _ = std::fs::create_dir_all(dir);
        let p = dir.join(format!("{id}.wav"));
        match write_wav_i16(&p, seg.audio()) {
            Ok(()) => wav = format!("recordings/{id}.wav"),
            Err(e) => emit(Event::Error { message: format!("write wav: {e:#}") }),
        }
    }
    let stopped = Event::Stopped { id: id.clone(), total_ms, wav };
    if let Some(dir) = save_dir {
        if let Ok(v) = serde_json::to_value(&stopped) {
            log.push(v);
        }
        let doc = serde_json::json!({ "id": id, "opts": {
            "source": opts.source, "partialIntervalMs": opts.partial_interval_ms,
            "vadSilenceMs": opts.vad_silence_ms, "hotwords": opts.hotwords, "hotwordAlpha": opts.hotword_alpha,
        }, "models": models.info(), "events": log });
        if let Err(e) = std::fs::write(dir.join(format!("{id}.json")), serde_json::to_string_pretty(&doc).unwrap_or_default()) {
            let _ = out.send(Event::Error { message: format!("write json: {e}") });
        }
        eprintln!("[session] saved {}/{id}.wav + .json", dir.display());
    }
    let _ = out.send(stopped);
}
