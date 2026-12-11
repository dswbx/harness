//! `serve` mode: one JSON object per line on stdin and stdout. `harness-core` is the only client.
//!
//! Requests:
//! - `{"op":"load"}`: load the models; answers `ready`.
//! - `{"op":"start","id","config":PipelineConfig,"hotwords":[..]}`: start a recording.
//! - `{"op":"audio","id","first_sample":N,"pcm":"<base64 s16le>"}`: audio of a recording.
//!   `first_sample` is the index of the first sample in the recording. A gap is filled with
//!   silence (at most `MAX_GAP_SAMPLES`; later audio goes right after that) and an overlap is
//!   dropped, so audio times stay right; both give an error decision.
//! - `{"op":"stop","id"}`: decode the rest; answers the last decisions, then `stopped`.
//! - `{"op":"cancel","id"}`: drop the recording without decoding. No answer.
//!
//! Output lines:
//! - `{"ev":"ready","models":{..},"load_ms":N}`
//! - `{"ev":"decision","id","d":Decision}`
//! - `{"ev":"stopped","id","duration_ms":N}`
//! - `{"ev":"error","id"?,"message"}`

use base64::Engine;
use harness_voice::audio::{place_chunk, s16le_to_f32, samples_to_ms};
use harness_voice::{Asr, Decision, PipelineConfig, Recorder, Vad};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{self, BufRead, Write};
use std::time::Instant;

use harness_voice::models::LoadedInfo;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Request {
    Load,
    Start {
        id: String,
        #[serde(default)]
        config: PipelineConfig,
        #[serde(default)]
        hotwords: Vec<String>,
    },
    Audio {
        id: String,
        first_sample: u64,
        pcm: String,
    },
    Stop {
        id: String,
    },
    Cancel {
        id: String,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "ev", rename_all = "snake_case")]
pub enum Out {
    Ready {
        models: LoadedInfo,
        load_ms: u64,
    },
    Decision {
        id: String,
        d: Decision,
    },
    Stopped {
        id: String,
        duration_ms: u64,
    },
    Error {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        message: String,
    },
}

/// What `serve` needs from the models. The real one loads ONNX models; tests use fakes.
pub trait Backend {
    type Vad: Vad;
    type Asr: Asr;
    /// Loads the models (called once).
    fn load(&mut self) -> anyhow::Result<LoadedInfo>;
    /// A VAD and a speech model handle for one recording (after `load`).
    fn parts(&mut self) -> anyhow::Result<(Self::Vad, Self::Asr)>;
}

/// Parses one request line. On error, returns the id if the line had one.
pub fn parse_request(line: &str) -> Result<Request, (Option<String>, String)> {
    serde_json::from_str::<Request>(line).map_err(|err| {
        let id = serde_json::from_str::<serde_json::Value>(line).ok().and_then(|v| v.get("id").and_then(|i| i.as_str().map(str::to_string)));
        (id, format!("bad request: {err}"))
    })
}

pub fn write_out(out: &mut impl Write, line: &Out) -> io::Result<()> {
    serde_json::to_writer(&mut *out, line)?;
    out.write_all(b"\n")?;
    out.flush()
}

struct Rec<V: Vad, A: Asr> {
    recorder: Recorder<V, A>,
    /// Index of the next sample expected.
    next_sample: u64,
}

pub struct Server<B: Backend> {
    backend: B,
    loaded: Option<LoadedInfo>,
    recs: HashMap<String, Rec<B::Vad, B::Asr>>,
}

impl<B: Backend> Server<B> {
    pub fn new(backend: B) -> Self {
        Self { backend, loaded: None, recs: HashMap::new() }
    }

    /// Loads once. Writes `ready` on the first load (and again on each `load` request).
    fn ensure_loaded(&mut self, always_ready: bool, out: &mut Vec<Out>) -> bool {
        if let Some(info) = &self.loaded {
            if always_ready {
                out.push(Out::Ready { models: info.clone(), load_ms: 0 });
            }
            return true;
        }
        let started = Instant::now();
        match self.backend.load() {
            Ok(info) => {
                let load_ms = started.elapsed().as_millis() as u64;
                eprintln!("harness-voice: models loaded in {load_ms} ms: {info:?}");
                out.push(Out::Ready { models: info.clone(), load_ms });
                self.loaded = Some(info);
                true
            }
            Err(err) => {
                out.push(Out::Error { id: None, message: format!("load: {err:#}") });
                false
            }
        }
    }

    /// Handles one request line. Returns the output lines.
    pub fn handle_line(&mut self, line: &str) -> Vec<Out> {
        let mut out = Vec::new();
        match parse_request(line) {
            Ok(req) => self.handle(req, &mut out),
            Err((id, message)) => out.push(Out::Error { id, message }),
        }
        out
    }

    pub fn handle(&mut self, req: Request, out: &mut Vec<Out>) {
        let err = |id: &str, message: String| Out::Error { id: Some(id.to_string()), message };
        match req {
            Request::Load => {
                self.ensure_loaded(true, out);
            }
            Request::Start { id, config, hotwords } => {
                if self.recs.contains_key(&id) {
                    out.push(err(&id, "recording already started".into()));
                    return;
                }
                if !self.ensure_loaded(false, out) {
                    out.push(err(&id, "models not loaded".into()));
                    return;
                }
                let (vad, asr) = match self.backend.parts() {
                    Ok(p) => p,
                    Err(e) => {
                        out.push(err(&id, format!("start: {e:#}")));
                        return;
                    }
                };
                self.recs.insert(id, Rec { recorder: Recorder::new(config, vad, asr, &hotwords), next_sample: 0 });
            }
            Request::Audio { id, first_sample, pcm } => {
                let Some(rec) = self.recs.get_mut(&id) else {
                    out.push(err(&id, "unknown recording".into()));
                    return;
                };
                let bytes = match base64::engine::general_purpose::STANDARD.decode(pcm.as_bytes()) {
                    Ok(b) => b,
                    Err(e) => {
                        out.push(err(&id, format!("bad pcm: {e}")));
                        return;
                    }
                };
                let mut samples = s16le_to_f32(&bytes);
                let mut decisions = Vec::new();
                let t = samples_to_ms(rec.next_sample as usize);
                // The core caps a gap already; this keeps a bad request from asking for any size.
                let at = place_chunk(rec.next_sample, first_sample);
                if at > rec.next_sample {
                    let gap = at - rec.next_sample;
                    let capped = if at < first_sample { " (the most there can be)" } else { "" };
                    decisions.push(Decision::Error {
                        t,
                        msg: format!("audio gap: expected sample {}, got {first_sample}; filled {gap} samples of silence{capped}", rec.next_sample),
                    });
                    decisions.extend(rec.recorder.push(&vec![0.0; gap as usize]));
                    rec.next_sample = at;
                } else if first_sample < rec.next_sample {
                    let overlap = ((rec.next_sample - first_sample) as usize).min(samples.len());
                    decisions.push(Decision::Error {
                        t,
                        msg: format!("audio overlap: expected sample {}, got {first_sample}; dropped {overlap} samples", rec.next_sample),
                    });
                    samples.drain(..overlap);
                }
                rec.next_sample += samples.len() as u64;
                decisions.extend(rec.recorder.push(&samples));
                out.extend(decisions.into_iter().map(|d| Out::Decision { id: id.clone(), d }));
            }
            Request::Stop { id } => {
                let Some(mut rec) = self.recs.remove(&id) else {
                    out.push(err(&id, "unknown recording".into()));
                    return;
                };
                out.extend(rec.recorder.finish().into_iter().map(|d| Out::Decision { id: id.clone(), d }));
                out.push(Out::Stopped { id, duration_ms: rec.recorder.duration_ms() });
            }
            Request::Cancel { id } => {
                self.recs.remove(&id);
            }
        }
    }
}

/// Answers requests until EOF. Returns the process exit code (0).
pub fn serve<B: Backend>(backend: B, input: impl BufRead, mut output: impl Write) -> io::Result<i32> {
    let mut server = Server::new(backend);
    for line in input.lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        for o in server.handle_line(&line) {
            write_out(&mut output, &o)?;
        }
    }
    Ok(0)
}

/// Encodes f32 samples as the `pcm` field of an audio request.
pub fn encode_pcm(samples: &[f32]) -> String {
    base64::engine::general_purpose::STANDARD.encode(harness_voice::audio::f32_to_s16le(samples))
}

#[cfg(test)]
mod tests {
    use super::*;
    use harness_voice::audio::MAX_GAP_SAMPLES;
    use harness_voice::decision::CloseWhy;
    use harness_voice::{AsrError, EnergyVad, Transcript};

    /// Says "hello" for any audio. Fails loading if told to.
    struct Fake {
        fail_load: bool,
    }

    struct Hello;
    impl Asr for Hello {
        fn transcribe(&mut self, _: &[f32]) -> Result<Transcript, AsrError> {
            Ok(Transcript { text: "hello".into(), words: vec![] })
        }
        fn set_hotwords(&mut self, _: &[String], _: f32) {}
    }

    impl Backend for Fake {
        type Vad = EnergyVad;
        type Asr = Hello;
        fn load(&mut self) -> anyhow::Result<LoadedInfo> {
            anyhow::ensure!(!self.fail_load, "no model files");
            Ok(LoadedInfo { asr: "fake".into(), vad: "energy".into(), provider: "cpu".into(), threads: 1, ort: "-".into() })
        }
        fn parts(&mut self) -> anyhow::Result<(EnergyVad, Hello)> {
            Ok((EnergyVad, Hello))
        }
    }

    fn tone(ms: usize) -> Vec<f32> {
        (0..ms * 16).map(|i| 0.2 * (i as f32 * 0.0864).sin()).collect()
    }

    fn run(lines: &[String], fail_load: bool) -> Vec<serde_json::Value> {
        let mut out = Vec::new();
        let code = serve(Fake { fail_load }, lines.join("\n").as_bytes(), &mut out).expect("io");
        assert_eq!(code, 0);
        String::from_utf8(out).expect("utf8").lines().map(|l| serde_json::from_str(l).expect("json")).collect()
    }

    fn audio(id: &str, first: usize, samples: &[f32]) -> String {
        serde_json::json!({ "op": "audio", "id": id, "first_sample": first, "pcm": encode_pcm(samples) }).to_string()
    }

    #[test]
    fn request_shapes() {
        assert_eq!(parse_request(r#"{"op":"load"}"#), Ok(Request::Load));
        let r = parse_request(r#"{"op":"start","id":"r1","hotwords":["Login"]}"#).expect("start");
        assert_eq!(r, Request::Start { id: "r1".into(), config: PipelineConfig::default(), hotwords: vec!["Login".into()] });
        let r = parse_request(r#"{"op":"start","id":"r1","config":{"vad_silence_ms":900}}"#).expect("start");
        assert!(matches!(r, Request::Start { config, .. } if config.vad_silence_ms == 900 && config.preroll_ms == 1000));
        assert_eq!(parse_request(r#"{"op":"nope","id":"r9"}"#).map_err(|e| e.0), Err(Some("r9".into())));
        assert_eq!(parse_request("not json").map_err(|e| e.0), Err(None));
        let line = serde_json::to_string(&Out::Error { id: None, message: "x".into() }).expect("json");
        assert_eq!(line, r#"{"ev":"error","message":"x"}"#);
    }

    #[test]
    fn a_whole_recording() {
        let mut a = vec![0.0; 300 * 16];
        a.extend(tone(800));
        a.extend(vec![0.0; 1000 * 16]);
        let mut lines = vec![r#"{"op":"load"}"#.to_string(), r#"{"op":"start","id":"r1","hotwords":["Login"]}"#.to_string()];
        let mut first = 0;
        for c in a.chunks(1600) {
            lines.push(audio("r1", first, c));
            first += c.len();
        }
        lines.push(r#"{"op":"stop","id":"r1"}"#.into());
        let out = run(&lines, false);
        assert_eq!(out[0]["ev"], "ready");
        assert_eq!(out[0]["models"]["asr"], "fake");
        let kinds: Vec<String> = out[1..].iter().filter(|o| o["ev"] == "decision").map(|o| o["d"]["k"].as_str().unwrap_or("").to_string()).collect();
        assert_eq!(kinds.first().map(String::as_str), Some("vad"));
        assert!(kinds.contains(&"open".to_string()) && kinds.contains(&"partial".to_string()), "{kinds:?}");
        let fin = out.iter().find(|o| o["d"]["k"] == "final").expect("final");
        assert_eq!(fin["d"]["text"], "hello");
        assert_eq!(fin["id"], "r1");
        let last = out.last().expect("out");
        assert_eq!((last["ev"].as_str(), last["duration_ms"].as_u64()), (Some("stopped"), Some(2100)));
        assert!(!out.iter().any(|o| o["ev"] == "error"), "{out:?}");
    }

    #[test]
    fn gaps_and_overlaps_keep_audio_time() {
        let mut s = Server::new(Fake { fail_load: false });
        let mut out = Vec::new();
        s.handle(Request::Start { id: "r".into(), config: PipelineConfig::default(), hotwords: vec![] }, &mut out);
        assert!(matches!(out[0], Out::Ready { .. }));
        let chunk = vec![0.0f32; 1600];
        let mut handle = |first: u64| {
            let mut o = Vec::new();
            s.handle(Request::Audio { id: "r".into(), first_sample: first, pcm: encode_pcm(&chunk) }, &mut o);
            o
        };
        assert!(handle(0).is_empty());
        let o = handle(3200);
        assert!(matches!(&o[0], Out::Decision { d: Decision::Error { t: 100, msg }, .. } if msg.contains("filled 1600 samples")), "{o:?}");
        let o = handle(4000);
        assert!(matches!(&o[0], Out::Decision { d: Decision::Error { msg, .. }, .. } if msg.contains("dropped 800 samples")), "{o:?}");
        // An absurd start fills at most 60 s, and the chunk goes right after that.
        let o = handle(u64::MAX - 10);
        assert!(
            matches!(&o[0], Out::Decision { d: Decision::Error { msg, .. }, .. } if msg.contains(&format!("filled {MAX_GAP_SAMPLES} samples of silence (the most"))),
            "{o:?}"
        );
        let mut o = Vec::new();
        s.handle(Request::Stop { id: "r".into() }, &mut o);
        // 1600 + 1600 gap + 1600 + 800 + 60 s + 1600 = 967_200 samples.
        let want = samples_to_ms(7200 + MAX_GAP_SAMPLES as usize);
        assert!(matches!(o.last(), Some(Out::Stopped { duration_ms, .. }) if *duration_ms == want), "{o:?}");
    }

    #[test]
    fn errors() {
        let lines = [
            r#"{"op":"audio","id":"zz","first_sample":0,"pcm":""}"#,
            r#"{"op":"stop","id":"zz"}"#,
            r#"{"op":"start","id":"a"}"#,
            r#"{"op":"start","id":"a"}"#,
            r#"{"op":"audio","id":"a","first_sample":0,"pcm":"!!"}"#,
            r#"{"op":"cancel","id":"a"}"#,
            r#"{"op":"stop","id":"a"}"#,
        ];
        let out = run(&lines.map(String::from), false);
        let msgs: Vec<&str> = out.iter().filter(|o| o["ev"] == "error").map(|o| o["message"].as_str().unwrap_or("")).collect();
        assert_eq!(msgs.len(), 5, "{out:?}");
        assert!(msgs[0].contains("unknown recording"));
        assert!(msgs[2].contains("already started"));
        assert!(msgs[3].starts_with("bad pcm"));
        assert!(msgs[4].contains("unknown recording"), "cancel drops it");

        let out = run(&[r#"{"op":"start","id":"a"}"#.to_string()], true);
        assert_eq!(out[0]["message"], "load: no model files");
        assert_eq!(out[1]["id"], "a");
    }

    #[test]
    fn stop_closes_an_open_utterance() {
        let mut s = Server::new(Fake { fail_load: false });
        let mut out = Vec::new();
        s.handle(Request::Start { id: "r".into(), config: PipelineConfig::default(), hotwords: vec![] }, &mut out);
        s.handle(Request::Audio { id: "r".into(), first_sample: 0, pcm: encode_pcm(&tone(600)) }, &mut out);
        s.handle(Request::Stop { id: "r".into() }, &mut out);
        assert!(out.iter().any(|o| matches!(o, Out::Decision { d: Decision::Close { why: CloseWhy::Stop, .. }, .. })));
    }
}
