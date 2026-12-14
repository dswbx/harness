//! Voice input on the host side (ADR 0047): follows the Voice setting (`AppSettingKey::Voice`)
//! like semantic search follows Search (`host/semantic.rs`). On: install the helper and models
//! (`voice::install`) and keep a `VoiceHelper` (its process starts with the first recording).
//! Off: close the helper. It also holds the recordings that run, prunes old audio
//! (`voice::retention`) at start and every 24 h, and stops the helper after 10 min idle.
//!
//! One thread with its own small runtime does the install, the idle check and the pruning, so
//! installs never overlap. `Harness::shutdown` stops it, kills the helper and marks the running
//! recordings `failed`.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::mpsc::{Receiver, RecvTimeoutError, sync_channel};
use std::time::{Duration, Instant};

use harness_voice::PipelineConfig;
use harness_voice::bundle::{self as files, InputInfo, Outcome, OutcomeState, RECORDING_VERSION, RecordingMeta};
use harness_voice::models::LoadedInfo;
use harness_voice::timeline::LabelRef;
use parking_lot::Mutex;
use tokio::sync::watch;

use crate::api::{
    AppSettingKey, EventKind, ThreadId, VoiceAction, VoiceClock, VoiceLabel, VoiceSettings, VoiceState, VoiceStatus, VoiceSurface, VoiceTurnTimeline,
};
use crate::search::install::HelperPin;
use crate::session::Session;
use crate::voice::bundle::{self, Recording, Stopped, VoiceSink};
use crate::voice::helper::{HelperConfig, VoiceHelper};
use crate::voice::install::{self, Pins};
use crate::voice::retention;

/// How often the thread looks whether the helper is idle.
const IDLE_CHECK: Duration = Duration::from_secs(60);
/// Longest wait for the helper's answer to `stop` (the last decode of a long utterance).
const STOP_TIMEOUT: Duration = Duration::from_secs(60);
/// The name of the timeline attachment a prompt gets.
pub(crate) const TIMELINE_ATTACHMENT: &str = "voice-timeline.md";

#[derive(Debug, Clone, Copy, Default)]
struct Want {
    on: bool,
    /// Bumped by every save of the setting: a save with `on` while it failed tries again.
    generation: u64,
    stop: bool,
}

/// The saved Voice settings (defaults when missing or broken).
pub(crate) fn settings(data_dir: &Path) -> VoiceSettings {
    crate::app_settings::load(data_dir, AppSettingKey::Voice).and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default()
}

pub(crate) fn is_on(value: Option<&serde_json::Value>) -> bool {
    value.and_then(|v| serde_json::from_value::<VoiceSettings>(v.clone()).ok()).is_some_and(|s| s.enabled)
}

/// What the thread and the commands share.
struct Inner {
    data_dir: PathBuf,
    pins: Pins,
    /// Shown while installing, or after an install failed. `None`: derived from the helper.
    install: Mutex<Option<VoiceState>>,
    /// The helper while voice is on and installed.
    helper: Mutex<Option<Arc<VoiceHelper>>>,
    /// Recordings that run (or are being stopped), by id.
    recordings: Mutex<HashMap<String, Arc<Recording>>>,
}

impl Inner {
    fn running_ids(&self) -> HashSet<String> {
        self.recordings.lock().keys().cloned().collect()
    }

    fn close_helper(&self) {
        if let Some(h) = self.helper.lock().take() {
            h.close();
        }
    }

    /// Prunes old audio if a retention is set.
    fn prune(&self) {
        let Some(days) = settings(&self.data_dir).keep_audio_days else { return };
        let n = retention::prune_now(&self.data_dir, days, &self.running_ids());
        if n > 0 {
            tracing::info!("voice: pruned the audio of {n} recordings older than {days} days");
        }
    }
}

pub(crate) struct VoiceControl {
    inner: Arc<Inner>,
    want: watch::Sender<Want>,
    /// Held while the thread turns voice on or off, and while downloads are removed.
    ops: Arc<tokio::sync::Mutex<()>>,
    thread: Mutex<Option<(std::thread::JoinHandle<()>, Receiver<()>)>>,
}

impl VoiceControl {
    /// Starts the thread; with `on`, it turns voice input on at once. `pins`: see `Options::voice_pins`.
    pub(crate) fn start(data_dir: &Path, on: bool, pins: Option<Pins>) -> Self {
        let inner = Arc::new(Inner {
            data_dir: data_dir.to_owned(),
            pins: pins.unwrap_or_else(Pins::current),
            install: Mutex::new(None),
            helper: Mutex::new(None),
            recordings: Mutex::new(HashMap::new()),
        });
        let want = Want { on, generation: u64::from(on), stop: false };
        let (tx, rx) = watch::channel(want);
        let ops = Arc::new(tokio::sync::Mutex::new(()));
        let (done_tx, done_rx) = sync_channel::<()>(1);
        let (i, o) = (inner.clone(), ops.clone());
        let thread = std::thread::Builder::new()
            .name("voice".into())
            .spawn(move || {
                run(i, rx, o);
                drop(done_tx);
            })
            .map_err(|e| tracing::warn!("voice thread did not start: {e}"))
            .ok()
            .map(|h| (h, done_rx));
        let control = Self { inner, want: tx, ops, thread: Mutex::new(thread) };
        if on {
            control.show_busy();
        }
        control
    }

    /// Shows `Downloading` at once when turning on needs a download, so the next status read
    /// never sees the `Off` or `Failed` from before.
    fn show_busy(&self) {
        let i = &self.inner;
        if i.pins.supported() && !install::is_installed(&i.data_dir, &i.pins) && matches!(self.state(), VoiceState::Off | VoiceState::Failed { .. }) {
            *i.install.lock() = Some(VoiceState::Downloading { done: 0, total: 0 });
        }
    }

    /// The Voice setting was saved. Off closes the helper at once (running recordings fail), so
    /// the next status read says `Off`.
    pub(crate) fn apply(&self, on: bool) {
        if on {
            self.show_busy();
        } else {
            self.inner.close_helper();
            *self.inner.install.lock() = None;
        }
        self.want.send_modify(|w| {
            w.on = on;
            w.generation += 1;
        });
    }

    pub(crate) fn is_on(&self) -> bool {
        self.want.borrow().on
    }

    fn state(&self) -> VoiceState {
        let i = &self.inner;
        if !i.pins.supported() {
            return VoiceState::Unsupported;
        }
        if let Some(s) = i.install.lock().clone() {
            return s;
        }
        match i.helper.lock().as_ref() {
            Some(h) => h.failed().map_or(VoiceState::Ready, |error| VoiceState::Failed { error }),
            None => VoiceState::Off,
        }
    }

    pub(crate) fn status(&self) -> VoiceStatus {
        let i = &self.inner;
        VoiceStatus { state: self.state(), installed: install::is_installed(&i.data_dir, &i.pins), download_bytes: i.pins.model_bytes() }
    }

    /// The helper, if voice input can record now.
    fn helper(&self) -> anyhow::Result<Arc<VoiceHelper>> {
        match self.state() {
            VoiceState::Ready => {}
            VoiceState::Unsupported => return Err(crate::error::unavailable(install::UNSUPPORTED)),
            VoiceState::Off => return Err(crate::error::unavailable("voice input is off")),
            VoiceState::Downloading { .. } => return Err(crate::error::unavailable("voice input is still downloading")),
            VoiceState::Failed { error } => return Err(crate::error::unavailable(format!("voice input failed: {error}"))),
        }
        self.inner.helper.lock().clone().ok_or_else(|| crate::error::unavailable("voice input is off"))
    }

    /// Starts a recording in `session`. Its live text goes to `sink`. Returns its id.
    pub(crate) fn start_recording(
        &self,
        session: &Session,
        thread_id: Option<ThreadId>,
        surface: VoiceSurface,
        hotwords: Vec<String>,
        labels: Vec<VoiceLabel>,
        sink: VoiceSink,
    ) -> anyhow::Result<String> {
        let helper = self.helper()?;
        session.log().writable()?;
        let thread = session.thread(thread_id)?;
        let id = bundle::new_id();
        let saved = settings(&self.inner.data_dir);
        let config = PipelineConfig { vad_silence_ms: saved.vad_silence_ms, ..PipelineConfig::default() };
        let words = word_list(&saved.words);
        let hotwords = with_words(&words, hotwords);
        let meta = RecordingMeta {
            v: RECORDING_VERSION,
            id: id.clone(),
            session_id: Some(session.id()),
            thread_id: Some(thread),
            surface: Some(surface.as_str().to_owned()),
            started_at_ms: Some(bundle::now_ms()),
            app: Some(
                option_env!("HARNESS_VOICE_VERSION").filter(|v| !v.is_empty()).map_or_else(|| format!("{} (dev)", env!("CARGO_PKG_VERSION")), str::to_owned),
            ),
            helper: Some(match &self.inner.pins.helper {
                HelperPin::Download { version, .. } => version.clone(),
                HelperPin::Local(path) => format!("local ({})", path.display()),
                HelperPin::Missing => "missing".to_owned(),
            }),
            settings: config.clone(),
            hotwords: hotwords.clone(),
            words,
            labels: labels.into_iter().map(|l| LabelRef { id: l.id, label: l.label }).collect(),
            input: InputInfo { format: Some("s16le".into()), sample_rate: Some(harness_voice::audio::SAMPLE_RATE), channels: Some(1), device: None },
            ..Default::default()
        };
        let mut meta = meta;
        // A helper that runs already says what it loaded; else the stop fills it in.
        if let Some(l) = helper.loaded() {
            fill_loaded(&mut meta, &l);
        }
        let dir = bundle::bundle_dir(session.dir(), &id);
        let rec = Arc::new(Recording::create(dir, &session.id(), meta, sink)?);
        self.inner.recordings.lock().insert(id.clone(), rec.clone());
        let r = rec.clone();
        if let Err(e) = helper.start(&id, &config, &hotwords, Arc::new(move |e| r.on_helper(e))) {
            self.inner.recordings.lock().remove(&id);
            tracing::warn!(session = session.id(), recording = id, "voice recording did not start: {e:#}");
            rec.end(OutcomeState::Failed, Some(format!("{e:#}")));
            return Err(e);
        }
        tracing::info!(
            session = session.id(),
            recording = id,
            surface = surface.as_str(),
            hotwords = hotwords.len(),
            vad_silence_ms = config.vad_silence_ms,
            "voice recording started"
        );
        Ok(id)
    }

    fn running(&self, id: &str) -> Option<Arc<Recording>> {
        self.inner.recordings.lock().get(id).cloned()
    }

    /// Audio of a running recording: s16le bytes from sample `first_sample`. The helper gets the
    /// sample where `audio.wav` put it (a gap is capped there).
    pub(crate) fn audio(&self, id: &str, first_sample: u64, pcm: &[u8]) -> anyhow::Result<()> {
        let rec = self.running(id).ok_or_else(|| crate::error::not_found(format!("no running voice recording {id}")))?;
        let helper = self.inner.helper.lock().clone().ok_or_else(|| crate::error::unavailable("voice input is off"))?;
        rec.append_audio(first_sample, pcm, |at| helper.audio(id, at, pcm))
    }

    /// Ends a running recording with `state` and removes it.
    fn end(&self, rec: &Recording, state: OutcomeState, error: Option<String>) {
        let helper = self.inner.helper.lock().clone();
        if let Some(h) = helper {
            if let Some(l) = h.loaded() {
                rec.update_meta(|m| fill_loaded(m, &l));
            }
            h.cancel(&rec.id);
        }
        log_end(rec, state, error.as_deref());
        rec.end(state, error);
        self.inner.recordings.lock().remove(&rec.id);
    }

    /// Stops a recording: waits for the helper's last decisions, writes the bundle and logs
    /// `VoiceRecorded`. A second stop while one runs is a conflict and changes nothing; a
    /// recording ended meanwhile (cancel, reload) is a conflict too, with nothing logged.
    pub(crate) async fn stop(&self, session: &Session, id: &str, actions: Vec<VoiceAction>, clock: VoiceClock) -> anyhow::Result<Stopped> {
        let Some(rec) = self.running(id).filter(|r| r.session_id == session.id()) else {
            if bundle::valid_id(id) && bundle::bundle_dir(session.dir(), id).join(files::RECORDING_FILE).is_file() {
                return Err(crate::error::conflict(format!("voice recording {id} is not running")));
            }
            return Err(crate::error::not_found(format!("no voice recording {id} in this Session")));
        };
        let fail = |why: String| {
            self.end(&rec, OutcomeState::Failed, Some(why.clone()));
            anyhow::anyhow!("the voice recording failed: {why}")
        };
        let waited = Instant::now();
        let rx = rec.begin_stop()?.map_err(fail)?;
        let helper = self.inner.helper.lock().clone();
        match helper.map(|h| h.stop(id)) {
            Some(Ok(())) => {}
            Some(Err(e)) => return Err(fail(format!("{e:#}"))),
            None => return Err(fail("voice input is off".into())),
        }
        let duration_ms = match tokio::time::timeout(STOP_TIMEOUT, rx).await {
            Ok(Ok(Ok(d))) => d,
            Ok(Ok(Err(why))) => return Err(fail(why)),
            Ok(Err(_)) => return Err(fail("the recording was ended".into())),
            Err(_) => return Err(fail(format!("the voice helper did not answer within {STOP_TIMEOUT:?}"))),
        };
        let stop_wait_ms = waited.elapsed().as_millis() as u64;
        let loaded = self.inner.helper.lock().as_ref().and_then(|h| h.loaded());
        let clock_json = serde_json::to_value(&clock).unwrap_or_default();
        let clock_samples = clock.samples.len();
        let stopped = rec.finish(duration_ms, actions, |m| {
            m.clock = clock_json;
            m.input.device = clock.device.clone();
            if let Some(l) = &loaded {
                fill_loaded(m, l);
            }
        });
        self.inner.recordings.lock().remove(id);
        let stopped = stopped?;
        let thread = files::read_meta(&rec.dir).ok().and_then(|m| m.thread_id);
        session.log().append(
            thread,
            EventKind::VoiceRecorded {
                recording_id: id.to_owned(),
                surface: files::read_meta(&rec.dir).ok().and_then(|m| m.surface),
                duration_ms: Some(stopped.duration_ms),
                utterances: stopped.utterances,
                words: stopped.words,
                actions: stopped.actions,
                model_id: loaded.map(|l| l.asr),
            },
        )?;
        tracing::info!(
            session = session.id(),
            recording = id,
            duration_ms,
            stop_wait_ms,
            utterances = stopped.utterances,
            words = stopped.words,
            actions = stopped.actions,
            clock_samples,
            "voice recording stopped"
        );
        Ok(stopped)
    }

    /// Cancels or discards a recording: a running one ends with `state`, a stopped one gets it as
    /// its outcome (unless it was sent).
    pub(crate) fn end_with(&self, session: &Session, id: &str, state: OutcomeState) -> anyhow::Result<()> {
        if let Some(rec) = self.running(id).filter(|r| r.session_id == session.id()) {
            self.end(&rec, state, None);
            return Ok(());
        }
        let dir = self.bundle(session, id)?;
        bundle::set_outcome(&dir, Outcome::new(state, bundle::now_ms()))?;
        tracing::info!(session = session.id(), recording = id, outcome = ?state, "voice recording outcome set");
        Ok(())
    }

    /// The webview that started a recording went away (reload, closed window): a running one is
    /// cancelled.
    pub(crate) fn release(&self, id: &str) {
        if let Some(rec) = self.running(id) {
            self.end(&rec, OutcomeState::Cancelled, Some("the window was reloaded or closed".into()));
        }
    }

    /// The folder of a recording of `session` that exists.
    fn bundle(&self, session: &Session, id: &str) -> anyhow::Result<PathBuf> {
        let dir = bundle::valid_id(id).then(|| bundle::bundle_dir(session.dir(), id));
        dir.filter(|d| d.join(files::RECORDING_FILE).is_file()).ok_or_else(|| crate::error::not_found(format!("no voice recording {id} in this Session")))
    }

    /// What a prompt sends of a stopped recording: the timeline Markdown and the row for
    /// `TurnStarted.voice_timelines`.
    pub(crate) fn for_prompt(&self, session: &Session, id: &str) -> anyhow::Result<(String, VoiceTurnTimeline)> {
        if self.running(id).is_some() {
            return Err(crate::error::conflict(format!("voice recording {id} still runs; stop it first")));
        }
        let dir = self.bundle(session, id)?;
        bundle::for_prompt(&dir, id)
    }

    /// Marks recordings as sent with a Turn.
    pub(crate) fn mark_sent(&self, session: &Session, sent: &[String], turn: &crate::acp::TurnStart) {
        for id in sent {
            let outcome = Outcome {
                turn_id: Some(turn.turn_id.clone()),
                thread_id: Some(turn.thread_id.clone()),
                seq: Some(turn.seq),
                ..Outcome::new(OutcomeState::Sent, bundle::now_ms())
            };
            match self.bundle(session, id).and_then(|dir| bundle::set_outcome(&dir, outcome)) {
                Ok(()) => tracing::info!(session = session.id(), recording = id, turn = turn.turn_id, seq = turn.seq, "voice recording sent"),
                Err(e) => tracing::warn!(recording = id, "marking a voice recording sent: {e:#}"),
            }
        }
    }

    /// Deletes the downloaded helper and models. Only while voice input is off.
    pub(crate) async fn remove_downloads(&self) -> anyhow::Result<()> {
        let off = || -> anyhow::Result<()> {
            anyhow::ensure!(!self.want.borrow().on, crate::error::conflict("turn voice input off before removing its downloads"));
            Ok(())
        };
        off()?;
        let _ops = self.ops.lock().await;
        off()?;
        let inner = self.inner.clone();
        tokio::task::spawn_blocking(move || install::remove(&inner.data_dir, &inner.pins)).await??;
        *self.inner.install.lock() = None;
        Ok(())
    }

    /// Marks the running recordings `failed`, kills the helper and stops the thread; waits at
    /// most `timeout`. Blocking.
    pub(crate) fn shutdown(&self, timeout: Duration) {
        let running: Vec<Arc<Recording>> = self.inner.recordings.lock().drain().map(|(_, r)| r).collect();
        let loaded = self.inner.helper.lock().as_ref().and_then(|h| h.loaded());
        for rec in running {
            if let Some(l) = &loaded {
                rec.update_meta(|m| fill_loaded(m, l));
            }
            let why = "the app quit while recording";
            log_end(&rec, OutcomeState::Failed, Some(why));
            rec.end(OutcomeState::Failed, Some(why.into()));
        }
        self.inner.close_helper();
        self.want.send_modify(|w| w.stop = true);
        let Some((handle, done)) = self.thread.lock().take() else { return };
        match done.recv_timeout(timeout) {
            Err(RecvTimeoutError::Disconnected) => {
                let _ = handle.join();
            }
            _ => tracing::warn!("voice thread did not stop within {timeout:?}"),
        }
    }

    /// Whether a helper process runs, and how many were started (tests).
    pub(crate) fn processes(&self) -> (bool, usize) {
        self.inner.helper.lock().as_ref().map_or((false, 0), |h| h.processes())
    }
}

impl Drop for VoiceControl {
    fn drop(&mut self) {
        self.want.send_modify(|w| w.stop = true);
    }
}

/// Logs the end of a running recording (no text, only the id, the state and the reason).
fn log_end(rec: &Recording, state: OutcomeState, error: Option<&str>) {
    match error {
        Some(why) if state == OutcomeState::Failed => tracing::warn!(session = rec.session_id, recording = rec.id, "voice recording failed: {why}"),
        _ => tracing::info!(session = rec.session_id, recording = rec.id, outcome = ?state, reason = error, "voice recording ended"),
    }
}

/// What the helper loaded, into `recording.json`: models (with the pinned sha256) and runtime.
fn fill_loaded(m: &mut RecordingMeta, l: &LoadedInfo) {
    m.models = l.models();
    m.runtime = l.runtime();
}

fn run(inner: Arc<Inner>, mut rx: watch::Receiver<Want>, ops: Arc<tokio::sync::Mutex<()>>) {
    let rt = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(rt) => rt,
        Err(e) => {
            tracing::warn!("voice: no runtime: {e}");
            return;
        }
    };
    rt.block_on(async move {
        inner.prune();
        let mut pruned = Instant::now();
        let mut done = 0;
        let mut open = true;
        while open {
            let want = *rx.borrow_and_update();
            if want.stop {
                break;
            }
            if want.generation != done {
                done = want.generation;
                let _ops = ops.lock().await;
                let failed = inner.helper.lock().as_ref().is_some_and(|h| h.failed().is_some());
                if !want.on {
                    inner.close_helper();
                    *inner.install.lock() = None;
                } else if !inner.pins.supported() {
                    *inner.install.lock() = None;
                } else if inner.helper.lock().is_none() || failed {
                    inner.close_helper();
                    let enabling = enable(&inner);
                    tokio::pin!(enabling);
                    // Another save that keeps it on does not restart the install.
                    let result = loop {
                        tokio::select! {
                            r = &mut enabling => break Some(r),
                            changed = rx.changed() => {
                                if changed.is_err() {
                                    open = false;
                                    break None;
                                }
                                let w = *rx.borrow();
                                if w.stop || !w.on {
                                    break None;
                                }
                                done = w.generation;
                            }
                        }
                    };
                    match result {
                        Some(Ok(helper)) => {
                            *inner.helper.lock() = Some(Arc::new(helper));
                            *inner.install.lock() = None;
                        }
                        Some(Err(e)) => {
                            tracing::warn!("voice: {e:#}");
                            *inner.install.lock() = Some(VoiceState::Failed { error: format!("{e:#}") });
                        }
                        // Cancelled: the next round turns it off or stops.
                        None => *inner.install.lock() = None,
                    }
                    continue;
                } else {
                    *inner.install.lock() = None;
                }
            }
            tokio::select! {
                changed = rx.changed() => open = changed.is_ok(),
                () = tokio::time::sleep(IDLE_CHECK) => {
                    let helper = inner.helper.lock().clone();
                    if let Some(h) = helper {
                        h.stop_if_idle();
                    }
                    if pruned.elapsed() >= retention::EVERY {
                        pruned = Instant::now();
                        inner.prune();
                    }
                }
            }
        }
        inner.close_helper();
    });
    rt.shutdown_background();
}

/// Installs what is missing and makes the helper (its process starts with the first recording).
async fn enable(inner: &Arc<Inner>) -> anyhow::Result<VoiceHelper> {
    let weak = Arc::downgrade(inner);
    let started = Instant::now();
    let downloading = !install::is_installed(&inner.data_dir, &inner.pins);
    if downloading {
        tracing::info!("voice: downloading the helper and models");
    }
    // The last quarter logged (0-4), so the log gets a line at 25, 50, 75 and 100 %.
    let logged = std::sync::atomic::AtomicU64::new(0);
    let installed = install::install(&inner.data_dir, &inner.pins, move |done, total| {
        let quarter = done.saturating_mul(4).checked_div(total).unwrap_or(0);
        if quarter > logged.fetch_max(quarter, std::sync::atomic::Ordering::Relaxed) {
            tracing::info!(done, total, "voice: download {}%", quarter * 25);
        }
        if let Some(i) = weak.upgrade() {
            *i.install.lock() = Some(VoiceState::Downloading { done, total });
        }
    })
    .await?;
    if downloading {
        tracing::info!(elapsed_ms = started.elapsed().as_millis() as u64, "voice: download done");
    }
    tracing::info!(helper = %installed.helper.display(), models = %installed.models_dir.display(), "voice: ready");
    Ok(VoiceHelper::new(HelperConfig::new(&installed.helper, &installed.models_dir)))
}

/// At most this many words of the user's word list go to a recording.
pub const MAX_WORDS: usize = 100;

/// The user's word list, trimmed, without empty ones and repeats (case does not count), capped.
fn word_list(words: &[String]) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    words.iter().map(|w| w.trim()).filter(|w| !w.is_empty() && seen.insert(w.to_lowercase())).take(MAX_WORDS).map(str::to_owned).collect()
}

/// The hotwords of a recording: the user's words first, then the Frontend's words not already there.
fn with_words(words: &[String], hotwords: Vec<String>) -> Vec<String> {
    let have: std::collections::HashSet<String> = words.iter().map(|w| w.to_lowercase()).collect();
    words.iter().cloned().chain(hotwords.into_iter().filter(|h| !have.contains(&h.to_lowercase()))).collect()
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_setting_is_on_only_when_enabled() {
        assert!(super::is_on(Some(&serde_json::json!({ "enabled": true }))));
        assert!(!super::is_on(Some(&serde_json::json!({ "enabled": false }))));
        assert!(!super::is_on(None));
    }

    #[test]
    fn the_word_list_goes_first_in_the_hotwords() {
        let words = super::word_list(&[" Turso ".into(), String::new(), "turso".into(), "Supabase".into()]);
        assert_eq!(words, ["Turso", "Supabase"]);
        assert_eq!(super::with_words(&words, vec!["Login".into(), "supabase".into()]), ["Turso", "Supabase", "Login"]);
    }
}
