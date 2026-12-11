//! voice-parakeet-server: Parakeet TDT v3 speech spike.
//!
//! Commands (same binary):
//!   serve [--port 7381]                      HTTP + WebSocket (default)
//!   transcribe <wav> [--hotwords a,b] [--alpha 1.5] [--runs N]
//!   stream <wav> [--speed N] [--hotwords a,b] [--partial-ms 500] [--silence-ms 700] [--save]
//!   concat <out.wav> <in.wav>... [--gap-ms 800]
//! Global: --provider cpu|coreml (coreml needs `--features coreml`), --eou (load the EOU model; off by default), --energy-vad

mod audio;
mod lang;
mod models;
mod pipeline;
mod server;
mod session;

use anyhow::{Context, Result, bail};
use models::{LoadOpts, Models};
use session::{Event, Input, SessionCfg, StartOpts};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;

const BOOL_FLAGS: [&str; 3] = ["--eou", "--energy-vad", "--save"];

struct Args {
    pos: Vec<String>,
    flags: HashMap<String, String>,
}

impl Args {
    fn parse() -> Result<Self> {
        let mut pos = vec![];
        let mut flags = HashMap::new();
        let mut it = std::env::args().skip(1);
        while let Some(a) = it.next() {
            if BOOL_FLAGS.contains(&a.as_str()) {
                flags.insert(a, "1".into());
            } else if a.starts_with("--") {
                let v = it.next().with_context(|| format!("{a} needs a value"))?;
                flags.insert(a, v);
            } else {
                pos.push(a);
            }
        }
        Ok(Self { pos, flags })
    }
    fn get(&self, k: &str) -> Option<&str> {
        self.flags.get(k).map(String::as_str)
    }
    fn has(&self, k: &str) -> bool {
        self.flags.contains_key(k)
    }
    fn num<T: std::str::FromStr>(&self, k: &str, d: T) -> Result<T> {
        match self.get(k) {
            Some(v) => v.parse().map_err(|_| anyhow::anyhow!("bad value for {k}: {v}")),
            None => Ok(d),
        }
    }
    fn hotwords(&self) -> Vec<String> {
        self.get("--hotwords").map(|s| s.split(',').map(|w| w.trim().to_string()).filter(|w| !w.is_empty()).collect()).unwrap_or_default()
    }
}

fn root() -> PathBuf {
    std::env::var_os("VP_ROOT").map(PathBuf::from).unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join(".."))
}

fn load(a: &Args, eou: bool, vad: bool) -> Result<Arc<Models>> {
    let coreml = match a.get("--provider").unwrap_or(if cfg!(feature = "coreml") { "coreml" } else { "cpu" }) {
        "cpu" => false,
        "coreml" => true,
        p => bail!("unknown provider {p}"),
    };
    let o = LoadOpts { coreml, eou: eou && a.has("--eou"), vad: vad && !a.has("--energy-vad") };
    Ok(Arc::new(Models::load(&root().join("models"), o)?))
}

#[tokio::main]
async fn main() -> Result<()> {
    let a = Args::parse()?;
    let cmd = a.pos.first().map(String::as_str).unwrap_or("serve");
    match cmd {
        "serve" => {
            let m = load(&a, true, true)?;
            server::serve(m, root(), a.num("--port", 7381u16)?).await
        }
        "transcribe" => transcribe(&a),
        "stream" => stream(&a).await,
        "concat" => concat(&a),
        c => bail!("unknown command {c} (serve | transcribe | stream | concat)"),
    }
}

fn transcribe(a: &Args) -> Result<()> {
    let path = PathBuf::from(a.pos.get(1).context("usage: transcribe <wav>")?);
    let audio = audio::read_wav(&path)?;
    let m = load(a, false, false)?;
    let hot = a.hotwords();
    let mut tdt = m.tdt.lock().unwrap();
    tdt.set_hotwords(&hot, a.num("--alpha", 1.5f32)?);
    let runs = a.num("--runs", 1usize)?.max(1);
    let mut d = tdt.decode(&audio)?;
    let mut times = vec![d.decode_ms];
    for _ in 1..runs {
        d = tdt.decode(&audio)?;
        times.push(d.decode_ms);
    }
    let fmt_lang = |l: &Option<lang::LangInfo>| match l {
        Some(l) => format!("{} ({}, {:.2})", l.code, l.name, l.confidence),
        None => "-".into(),
    };
    println!("file:     {} ({:.2} s){}", path.display(), d.audio_ms / 1000.0, if hot.is_empty() { String::new() } else { format!(" hotwords={hot:?}") });
    println!("text:     {}", d.text);
    println!("lang:     {}", fmt_lang(&lang::detect(&d.text)));
    for s in lang::segments(&d.text) {
        println!("  seg:    [{}] {}", s.lang.as_ref().map(|l| l.code).unwrap_or("-"), s.text);
    }
    let words: Vec<String> = d.words.iter().map(|w| format!("{}@{:.2}-{:.2}", w.w, w.start_ms / 1000.0, w.end_ms / 1000.0)).collect();
    println!("words:    {}", words.join(" "));
    println!("decode:   {:?} ms (last RTF {:.3})", times, d.rtf());
    Ok(())
}

async fn stream(a: &Args) -> Result<()> {
    let path = PathBuf::from(a.pos.get(1).context("usage: stream <wav> [--speed N]")?);
    let audio = audio::read_wav(&path)?;
    let m = load(a, true, true)?;
    let speed: f64 = a.num("--speed", 1.0)?;
    let opts = StartOpts {
        source: "file".into(),
        partial_interval_ms: a.num("--partial-ms", 500)?,
        vad_silence_ms: a.num("--silence-ms", 700)?,
        hotwords: a.hotwords(),
        hotword_alpha: a.num("--alpha", 1.5)?,
        ..Default::default()
    };
    let save_dir = a.has("--save").then(|| root().join("recordings"));
    let (itx, irx) = tokio::sync::mpsc::unbounded_channel();
    let (otx, mut orx) = tokio::sync::mpsc::unbounded_channel::<Event>();
    println!("{}", Event::ready(&m).json());
    let sess = tokio::spawn(session::run(m.clone(), SessionCfg { opts, speed, save_dir }, irx, otx));

    // Feed 20 ms chunks at `speed` x real time (0 = as fast as possible).
    let fed = Arc::new(AtomicU64::new(0));
    let fed2 = fed.clone();
    let feeder = tokio::spawn(async move {
        let mut tick = (speed > 0.0).then(|| tokio::time::interval(std::time::Duration::from_secs_f64(0.02 / speed)));
        for (i, c) in audio.chunks(320).enumerate() {
            if let Some(t) = tick.as_mut() {
                t.tick().await;
            }
            let _ = itx.send(Input::Audio(c.to_vec()));
            fed2.store(((i * 320 + c.len()) / 16) as u64, Ordering::Relaxed);
        }
        let _ = itx.send(Input::Stop);
    });

    let t0 = Instant::now();
    while let Some(e) = orx.recv().await {
        // `_fedMs`: audio ms fed so far when the event was printed (to see latency).
        let mut v = serde_json::to_value(&e)?;
        v["_fedMs"] = fed.load(Ordering::Relaxed).into();
        v["_wallMs"] = (t0.elapsed().as_millis() as u64).into();
        println!("{v}");
    }
    feeder.await?;
    sess.await?;
    Ok(())
}

fn concat(a: &Args) -> Result<()> {
    let out = a.pos.get(1).context("usage: concat <out.wav> <in.wav>...")?;
    let gap = vec![0.0f32; a.num("--gap-ms", 800usize)? * 16];
    let mut all = Vec::new();
    for (i, p) in a.pos[2..].iter().enumerate() {
        if i > 0 {
            all.extend_from_slice(&gap);
        }
        all.extend(audio::read_wav(Path::new(p))?);
    }
    audio::write_wav_i16(Path::new(out), &all)?;
    eprintln!("wrote {out} ({:.2} s)", audio::samples_to_ms(all.len()) / 1000.0);
    Ok(())
}
