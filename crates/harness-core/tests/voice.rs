//! Voice input (ADR 0044) through the Harness: the Voice setting, a recording from start to
//! `VoiceStop`, the Voice Bundle, `VoiceRecorded`, a prompt that carries the recording, cancel,
//! discard, and shutdown.
//!
//! `a_recording_with_a_fake_helper` runs everywhere: a made-up model and a helper in sh.
//! `a_recording_with_the_real_models` runs only with the real helper and models:
//!
//! ```text
//! cargo build --release -p harness-voice-helper
//! HARNESS_VOICE_HELPER=$PWD/target/release/harness-voice HARNESS_VOICE_MODELS=$PWD/spikes/voice-parakeet/models \
//!   cargo test -p harness-core --test voice -- --nocapture
//! ```
#![allow(clippy::unwrap_used, reason = "tests fail loudly")]

mod common;
use common::{fake_agent_bin, wait_until};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use harness_core::Harness;
use harness_core::api::{
    AgentInfo, AppSettingKey, Command, CommandResult, EventKind, FrontendManifest, VoiceAction, VoiceClock, VoiceClockSample, VoiceExcluded, VoiceItemKind,
    VoiceLabel, VoiceLive, VoiceState, VoiceSurface, VoiceTarget, VoiceTimelineItem, VoiceTurnTimeline,
};
use harness_core::search::install::HelperPin;
use harness_core::voice::install::{ModelFile, ModelPin, Pins};
use harness_voice::bundle::{self as files, OutcomeState};
use parking_lot::Mutex;

fn harness(data: &Path, voice_pins: Option<Pins>) -> Arc<Harness> {
    let agent = AgentInfo {
        id: "fake".into(),
        name: "Fake".into(),
        command: fake_agent_bin().display().to_string(),
        args: vec![],
        env: Default::default(),
        source: Default::default(),
        version: None,
        icon: None,
        install: Default::default(),
    };
    let options = harness_core::host::Options { restore_retries: vec![Duration::from_millis(1); 3], voice_pins, ..Default::default() };
    let h = Harness::with_options(data.to_owned(), vec![agent], options).unwrap();
    h.register_frontend(FrontendManifest { id: "inspector".into(), name: "I".into(), version: "0".into(), instructions: None, frontend_tools: vec![] });
    h
}

async fn create(h: &Harness, folder: &Path) -> String {
    let CommandResult::SessionCreated { session_id } = h
        .execute(Command::CreateSession {
            folder: folder.display().to_string(),
            agent_id: "fake".into(),
            frontend_id: "inspector".into(),
            title: Some("Made-up voice".into()),
            branch: None,
            worktree: false,
            new_branch: None,
            pr: None,
            mcp_servers: vec![],
            task: None,
            account_id: None,
        })
        .await
        .unwrap()
    else {
        panic!()
    };
    session_id
}

async fn set_voice(h: &Harness, enabled: bool) {
    let value = serde_json::json!({ "enabled": enabled });
    h.execute(Command::SetAppSetting { key: AppSettingKey::Voice, value: Some(value) }).await.unwrap();
}

async fn state(h: &Harness) -> VoiceState {
    let CommandResult::VoiceStatus { status } = h.execute(Command::GetVoiceStatus).await.unwrap() else { panic!() };
    status.state
}

async fn wait_ready(h: &Harness) {
    let deadline = std::time::Instant::now() + Duration::from_secs(20);
    loop {
        let s = state(h).await;
        if s == VoiceState::Ready {
            return;
        }
        assert!(std::time::Instant::now() < deadline, "voice not ready: {s:?}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

type Live = Arc<Mutex<Vec<VoiceLive>>>;

fn sink() -> (Live, harness_core::voice::VoiceSink) {
    let seen: Live = Default::default();
    let s = seen.clone();
    (
        seen,
        Box::new(move |l: &VoiceLive| {
            s.lock().push(l.clone());
            true
        }),
    )
}

fn start(h: &Harness, sid: &str, live: harness_core::voice::VoiceSink) -> String {
    h.voice_start(
        sid,
        None,
        VoiceSurface::Canvas,
        vec!["Login".into(), "API notes".into()],
        vec![VoiceLabel { id: Some("r1".into()), label: "Login".into() }, VoiceLabel { id: Some("r2".into()), label: "API notes".into() }],
        live,
    )
    .unwrap()
}

fn actions() -> Vec<VoiceAction> {
    let a = |t_ms: f64, id: &str, label: &str| VoiceAction {
        t_ms,
        end_ms: None,
        kind: "el.select".into(),
        target: VoiceTarget { id: id.into(), label: label.into(), kind: "rect".into() },
        detail: serde_json::Value::Null,
        text: None,
        perf_ms: Some(1000.0 + t_ms),
    };
    vec![a(600.0, "r1", "Login"), a(2500.0, "r2", "API notes")]
}

fn clock() -> VoiceClock {
    VoiceClock {
        method: Some("output-timestamp".into()),
        sample_rate: Some(16_000),
        start_frame: Some(0.0),
        perf_at_start: Some(1000.0),
        samples: vec![VoiceClockSample { context_time: 1.0, performance_time: 2000.0 }],
        device: Some("Made-up Mic".into()),
    }
}

fn pcm(samples: &[f32]) -> Vec<u8> {
    harness_voice::audio::f32_to_s16le(samples)
}

/// Feeds audio in 100 ms chunks, like the webview.
fn feed(h: &Harness, id: &str, audio: &[f32]) {
    for (i, c) in audio.chunks(1600).enumerate() {
        h.voice_audio(id, (i * 1600) as u64, &pcm(c)).unwrap();
    }
}

async fn stop(h: &Harness, sid: &str, id: &str) -> (String, String) {
    let (text, md, _) = stop_items(h, sid, id).await;
    (text, md)
}

async fn stop_items(h: &Harness, sid: &str, id: &str) -> (String, String, Vec<VoiceTimelineItem>) {
    let r = h
        .execute(Command::VoiceStop { session_id: sid.into(), recording_id: id.into(), actions: actions(), clock: clock() })
        .await
        .unwrap_or_else(|e| panic!("VoiceStop: {e:?}"));
    let CommandResult::VoiceStopped { recording_id, text, timeline_md, items } = r else { panic!("{r:?}") };
    assert_eq!(recording_id, id);
    (text, timeline_md, items)
}

fn bundle_dir(data: &Path, sid: &str, id: &str) -> PathBuf {
    data.join("sessions").join(sid).join("voice").join(id)
}

/// Checks a stopped recording's bundle: every file there, two actions, a final.
fn check_bundle(data: &Path, sid: &str, id: &str, samples: usize) -> files::Bundle {
    let dir = bundle_dir(data, sid, id);
    let b = files::read(&dir).unwrap();
    assert_eq!(b.meta.id, id);
    assert_eq!(b.meta.session_id.as_deref(), Some(sid));
    assert!(b.meta.thread_id.is_some());
    assert_eq!(b.meta.surface.as_deref(), Some("canvas"));
    assert_eq!(b.meta.hotwords, vec!["Login".to_string(), "API notes".to_string()]);
    assert_eq!(b.meta.labels.len(), 2);
    assert_eq!(b.meta.input.device.as_deref(), Some("Made-up Mic"));
    assert_eq!(b.meta.clock["method"], "output-timestamp");
    assert!(b.meta.models.asr.is_some() && b.meta.runtime.provider.is_some(), "{:?}", b.meta);
    assert_eq!(b.audio.as_ref().map(Vec::len), Some(samples));
    assert_eq!(b.meta.audio.bytes, Some(44 + 2 * samples as u64));
    assert_eq!(b.actions.len(), 2);
    assert!(b.decisions.iter().any(|d| matches!(d, harness_voice::Decision::Final { .. })));
    assert_eq!(b.decisions.iter().filter(|d| matches!(d, harness_voice::Decision::Merge { .. })).count(), 2);
    assert!(b.timeline.is_some());
    b
}

fn voice_recorded(h: &Harness, sid: &str) -> Vec<(String, u32, u32)> {
    h.session_events(sid)
        .unwrap()
        .iter()
        .filter_map(|e| match &e.kind {
            EventKind::VoiceRecorded { recording_id, words, actions, .. } => Some((recording_id.clone(), *words, *actions)),
            _ => None,
        })
        .collect()
}

fn outcome(data: &Path, sid: &str, id: &str) -> Option<files::Outcome> {
    files::read_meta(&bundle_dir(data, sid, id)).unwrap().outcome
}

/// A fake helper in sh: speech on the first audio (VAD and a partial), a final with words at stop.
const FAKE_HELPER: &str = r#"#!/bin/sh
spoke=""
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
  case "$line" in
    *'"op":"load"'*)
      echo '{"ev":"ready","models":{"asr":"made-up-asr@1","vad":"energy","provider":"cpu","threads":1,"ort":"-"},"load_ms":1}' ;;
    *'"op":"audio"'*)
      case " $spoke " in *" $id "*) ;; *)
        spoke="$spoke $id"
        printf '{"ev":"decision","id":"%s","d":{"k":"vad","t":64,"at":0,"speaking":true,"p":0.9}}\n' "$id"
        printf '{"ev":"decision","id":"%s","d":{"k":"partial","utt":1,"t":100,"from":0,"to":100,"decode_ms":5,"text":"make this"}}\n' "$id" ;;
      esac ;;
    *'"op":"stop"'*)
      printf '{"ev":"decision","id":"%s","d":{"k":"close","utt":1,"t":300,"why":"stop","silence_ms":0,"cut":300}}\n' "$id"
      printf '{"ev":"decision","id":"%s","d":{"k":"final","utt":1,"t":300,"start":0,"end":300,"decode_ms":5,"text":"make this bigger","words":[{"w":"make","s":100,"e":300},{"w":"this","s":400,"e":600},{"w":"bigger","s":1000,"e":1400}]}}\n' "$id"
      printf '{"ev":"stopped","id":"%s","duration_ms":300}\n' "$id" ;;
  esac
done
"#;

/// Made-up models that count as installed, and the fake helper.
fn fake_pins(data: &Path, scratch: &Path) -> Pins {
    let model = |id: &str, name: &str, bytes: &[u8]| {
        let dir = data.join("models").join(id);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(name), bytes).unwrap();
        ModelPin {
            id: id.into(),
            files: vec![ModelFile { name: name.into(), url: "https://example.invalid/x".into(), sha256: "0".repeat(64), size: bytes.len() as u64 }],
        }
    };
    let exe = scratch.join("fake-voice");
    std::fs::write(&exe, FAKE_HELPER).unwrap();
    std::fs::set_permissions(&exe, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    Pins {
        asr: model("made-up-asr@1", "vocab.txt", b"made-up"),
        vad: model("made-up-vad@1", "vad.onnx", b"vad"),
        helper: HelperPin::Local(exe),
        insecure: false,
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_recording_with_a_fake_helper() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let pins = fake_pins(&data, dir.path());
    let h = harness(&data, Some(pins));
    let sid = create(&h, dir.path()).await;

    // Off by default: no recording.
    assert_eq!(state(&h).await, VoiceState::Off);
    assert!(!h.voice_enabled());
    assert!(h.voice_start(&sid, None, VoiceSurface::Chat, vec![], vec![], sink().1).is_err());
    set_voice(&h, true).await;
    assert!(h.voice_enabled());
    wait_ready(&h).await;

    // A recording from start to stop.
    let (live, s) = sink();
    let id = start(&h, &sid, s);
    assert!(id.starts_with("rec_"), "{id}");
    let audio = vec![0.1f32; 16_000];
    feed(&h, &id, &audio);
    wait_until("a partial", Duration::from_secs(5), || live.lock().iter().any(|l| matches!(l, VoiceLive::Partial { .. }))).await;
    let (text, timeline_md, items) = stop_items(&h, &sid, &id).await;
    assert_eq!(text, "make this bigger");
    // The lines of the timeline, in order, with each action's line in `actions.jsonl`.
    let rows: Vec<(VoiceItemKind, Option<u32>, &str)> = items.iter().map(|i| (i.kind, i.action, i.text.as_str())).collect();
    assert_eq!(
        rows,
        [
            (VoiceItemKind::Speech, None, "make this"),
            (VoiceItemKind::Action, Some(0), "selected rect \"Login\" (#r1)"),
            (VoiceItemKind::Speech, None, "bigger"),
            (VoiceItemKind::Action, Some(1), "selected rect \"API notes\" (#r2)"),
        ]
    );
    assert!(timeline_md.contains("Login") && timeline_md.contains("API notes"), "{timeline_md}");
    assert!(live.lock().iter().any(|l| matches!(l, VoiceLive::Final { text, .. } if text == "make this bigger")));
    assert!(h.voice_audio(&id, 16_000, &pcm(&[0.0; 10])).is_err(), "no audio after stop");
    let b = check_bundle(&data, &sid, &id, audio.len());
    assert_eq!(b.timeline.as_deref(), Some(timeline_md.as_str()));
    assert_eq!(b.meta.outcome, None, "open until sent or discarded");
    assert_eq!(voice_recorded(&h, &sid), vec![(id.clone(), 3, 2)]);
    // A second stop is a conflict.
    assert!(h.execute(Command::VoiceStop { session_id: sid.clone(), recording_id: id.clone(), actions: vec![], clock: VoiceClock::default() }).await.is_err());

    // A prompt carries it: the timeline goes as an attachment, the Turn lists it, it is sent.
    h.execute(Command::Prompt {
        session_id: sid.clone(),
        thread_id: None,
        text: "make this bigger".into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![id.clone()],
        voice_excluded: vec![],
    })
    .await
    .unwrap();
    let events = h.session_events(&sid).unwrap();
    let (seq, turn_id, attachments, timelines) = events
        .iter()
        .find_map(|e| match &e.kind {
            EventKind::TurnStarted { voice, turn_id, attachments, voice_timelines, .. } if voice == &vec![id.clone()] => {
                Some((e.seq, turn_id.clone(), attachments.clone(), voice_timelines.clone()))
            }
            _ => None,
        })
        .expect("a TurnStarted with the recording");
    // The log has what the message shows: counts and the rows the Agent got.
    assert_eq!(timelines, vec![VoiceTurnTimeline { recording_id: id.clone(), duration_ms: Some(300), words: 3, actions: 2, excluded: 0, items, more: 0 }]);
    assert_eq!(attachments.len(), 1);
    assert_eq!(attachments[0].name, "voice-timeline.md");
    assert!(attachments[0].path.contains("/attachments/"), "{}", attachments[0].path);
    assert_eq!(std::fs::read_to_string(&attachments[0].path).unwrap(), timeline_md);
    let o = outcome(&data, &sid, &id).unwrap();
    assert_eq!((o.state, o.turn_id.as_deref(), o.seq), (OutcomeState::Sent, Some(turn_id.as_str()), Some(seq)));
    assert!(o.excluded_actions.is_empty());
    // Discarding a sent one keeps it sent.
    h.execute(Command::VoiceDiscard { session_id: sid.clone(), recording_id: id.clone() }).await.unwrap();
    assert_eq!(outcome(&data, &sid, &id).unwrap().state, OutcomeState::Sent);
    // A prompt with an unknown or running recording fails before any Turn.
    let bad = Command::Prompt {
        session_id: sid.clone(),
        thread_id: None,
        text: "x".into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec!["rec_../../x".into()],
        voice_excluded: vec![],
    };
    assert!(h.execute(bad).await.is_err());

    // Unticked actions: the attached timeline and the Turn go without them, `actions.jsonl` keeps
    // them, and the outcome lists them. Indexes that name no action are ignored.
    let id6 = start(&h, &sid, sink().1);
    feed(&h, &id6, &audio[..1600]);
    stop(&h, &sid, &id6).await;
    h.execute(Command::Prompt {
        session_id: sid.clone(),
        thread_id: None,
        text: "make this bigger".into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![id6.clone()],
        voice_excluded: vec![
            VoiceExcluded { recording_id: id6.clone(), actions: vec![0, 0, 9] },
            VoiceExcluded { recording_id: "rec_other".into(), actions: vec![1] },
        ],
    })
    .await
    .unwrap();
    let events = h.session_events(&sid).unwrap();
    let (attachments, timelines) = events
        .iter()
        .find_map(|e| match &e.kind {
            EventKind::TurnStarted { voice, attachments, voice_timelines, .. } if voice == &vec![id6.clone()] => {
                Some((attachments.clone(), voice_timelines.clone()))
            }
            _ => None,
        })
        .unwrap();
    let sent = std::fs::read_to_string(&attachments[0].path).unwrap();
    assert!(!sent.contains("Login") && sent.contains("API notes"), "{sent}");
    assert_eq!((timelines[0].actions, timelines[0].excluded), (1, 1));
    assert_eq!(timelines[0].items.iter().filter_map(|i| i.action).collect::<Vec<_>>(), vec![1], "indexes stay those of actions.jsonl");
    let b = files::read(&bundle_dir(&data, &sid, &id6)).unwrap();
    assert_eq!(b.actions.len(), 2, "actions.jsonl keeps the unticked action");
    assert!(b.timeline.unwrap().contains("Login"), "timeline.md stays as recorded");
    assert_eq!(b.meta.outcome.unwrap().excluded_actions, vec![0]);

    // Cancel: no text, the bundle stays.
    let id2 = start(&h, &sid, sink().1);
    feed(&h, &id2, &audio[..3200]);
    h.execute(Command::VoiceCancel { session_id: sid.clone(), recording_id: id2.clone() }).await.unwrap();
    assert_eq!(outcome(&data, &sid, &id2).unwrap().state, OutcomeState::Cancelled);
    assert_eq!(files::read_audio(&bundle_dir(&data, &sid, &id2)).unwrap().map(|a| a.len()), Some(3200));
    // A cancelled recording still names the models the helper loaded.
    let m = files::read_meta(&bundle_dir(&data, &sid, &id2)).unwrap();
    assert_eq!(m.models.asr.map(|a| a.id).as_deref(), Some("made-up-asr@1"), "{:?}", m.runtime);
    // Discard after a stop.
    let id3 = start(&h, &sid, sink().1);
    feed(&h, &id3, &audio[..1600]);
    stop(&h, &sid, &id3).await;
    h.execute(Command::VoiceDiscard { session_id: sid.clone(), recording_id: id3.clone() }).await.unwrap();
    assert_eq!(outcome(&data, &sid, &id3).unwrap().state, OutcomeState::Discarded);
    // A window that went away cancels its running recording.
    let id4 = start(&h, &sid, sink().1);
    h.voice_release(&id4);
    assert_eq!(outcome(&data, &sid, &id4).unwrap().state, OutcomeState::Cancelled);
    assert_eq!(h.voice_processes(), (true, 1), "one helper process for all of them");

    // Downloads stay while voice is on.
    assert!(h.execute(Command::RemoveVoiceDownloads).await.is_err());

    // Quitting while recording marks the bundle failed and kills the helper.
    let id5 = start(&h, &sid, sink().1);
    h.shutdown().await;
    let o = outcome(&data, &sid, &id5).unwrap();
    assert_eq!(o.state, OutcomeState::Failed);
    assert!(o.error.is_some_and(|e| e.contains("quit")));
    assert!(!h.voice_processes().0);
    drop(h);

    // Off: downloads can go; other models stay.
    let h = harness(&data, Some(fake_pins(&data, dir.path())));
    std::fs::create_dir_all(data.join("models/bge-made-up@1")).unwrap();
    wait_ready(&h).await;
    set_voice(&h, false).await;
    assert_eq!(state(&h).await, VoiceState::Off);
    h.execute(Command::RemoveVoiceDownloads).await.unwrap();
    assert!(!data.join("models/made-up-asr@1").exists() && !data.join("models/made-up-vad@1").exists());
    assert!(data.join("models/bge-made-up@1").exists());
    h.shutdown().await;
}

/// The real helper and models: live partials and finals, a complete bundle, and a replay of it
/// that matches.
#[tokio::test(flavor = "multi_thread")]
async fn a_recording_with_the_real_models() {
    let env = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    let (Some(models), Some(helper)) = (env("HARNESS_VOICE_MODELS"), env("HARNESS_VOICE_HELPER")) else {
        eprintln!("skipped: set HARNESS_VOICE_MODELS and HARNESS_VOICE_HELPER to run the real voice test");
        return;
    };
    use harness_voice::models::{ASR_FILES, MODEL_ID, VAD_FILE, VAD_ID};
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    // The installed layout, linked from the given models dir (planned or spike layout).
    let asr_src = [models.join(MODEL_ID), models.join("tdt-v3-int8")].into_iter().find(|d| d.join("vocab.txt").is_file()).expect("a Parakeet model dir");
    let vad_src = [models.join(VAD_ID).join(VAD_FILE.name), models.join(VAD_FILE.name)].into_iter().find(|p| p.is_file()).expect("silero_vad.onnx");
    let asr_dir = data.join("models").join(MODEL_ID);
    std::fs::create_dir_all(&asr_dir).unwrap();
    for f in ASR_FILES {
        std::os::unix::fs::symlink(asr_src.join(f.name), asr_dir.join(f.name)).unwrap();
    }
    let vad_dir = data.join("models").join(VAD_ID);
    std::fs::create_dir_all(&vad_dir).unwrap();
    std::os::unix::fs::symlink(&vad_src, vad_dir.join(VAD_FILE.name)).unwrap();
    // The build's pins, with the helper from `HARNESS_VOICE_HELPER`.
    let pins = Pins { helper: HelperPin::Local(helper.clone()), ..Pins::current() };
    let h = harness(&data, Some(pins));
    let sid = create(&h, dir.path()).await;
    set_voice(&h, true).await;
    wait_ready(&h).await;

    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("../harness-voice/tests/fixtures/en-commands.wav");
    let audio = harness_voice::audio::read_wav(&fixture).unwrap();
    let (live, s) = sink();
    let id = start(&h, &sid, s);
    feed(&h, &id, &audio);
    let (text, timeline_md) = stop(&h, &sid, &id).await;
    eprintln!("text: {text}\ntimeline:\n{timeline_md}");
    assert!(text.to_lowercase().contains("bigger"), "{text}");
    let live = live.lock().clone();
    assert!(live.iter().any(|l| matches!(l, VoiceLive::Partial { .. })), "{live:?}");
    assert!(live.iter().any(|l| matches!(l, VoiceLive::Final { .. })), "{live:?}");
    assert!(live.iter().any(|l| matches!(l, VoiceLive::Vad { speaking: true, .. })), "{live:?}");
    let b = check_bundle(&data, &sid, &id, audio.len());
    assert_eq!(b.meta.models.asr.as_ref().map(|m| m.id.as_str()), Some(MODEL_ID));
    assert_eq!(b.meta.models.vad.as_ref().map(|m| m.id.as_str()), Some(VAD_ID));
    assert_eq!(voice_recorded(&h, &sid).len(), 1);
    h.shutdown().await;

    // Replay with the recorded settings: no diff (exit 0).
    let out = std::process::Command::new(&helper).arg("replay").arg(bundle_dir(&data, &sid, &id)).arg("--models").arg(data.join("models")).output().unwrap();
    assert!(out.status.success(), "replay differs:\n{}\n{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
}
