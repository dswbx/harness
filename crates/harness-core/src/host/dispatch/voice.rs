//! Commands: voice input (ADR 0044). Starting a recording and its audio are not Commands: the
//! host adapter calls `Harness::voice_start` (with a live channel) and `Harness::voice_audio` (raw
//! bytes, no JSON).

use harness_voice::bundle::OutcomeState;

use crate::api::*;
use crate::host::Harness;
use crate::voice::VoiceSink;

impl Harness {
    /// Starts a Voice Recording in an existing Session. The live text (`VoiceLive`) goes to `sink`
    /// until the recording stops or `sink` returns `false`. Returns the recording id
    /// (`rec_<uuid v7>`).
    pub fn voice_start(
        &self,
        session_id: &str,
        thread_id: Option<ThreadId>,
        surface: VoiceSurface,
        hotwords: Vec<String>,
        labels: Vec<VoiceLabel>,
        sink: VoiceSink,
    ) -> anyhow::Result<String> {
        self.ensure_open()?;
        let session = self.session(session_id)?;
        self.voice.start_recording(&session, thread_id, surface, hotwords, labels, sink)
    }

    /// Audio of a running recording: 16 kHz mono s16le bytes, the first one being sample
    /// `first_sample` of the recording.
    pub fn voice_audio(&self, recording_id: &str, first_sample: u64, pcm: &[u8]) -> anyhow::Result<()> {
        self.ensure_open()?;
        self.voice.audio(recording_id, first_sample, pcm)
    }

    /// The window that started a recording went away: a running one is cancelled.
    pub fn voice_release(&self, recording_id: &str) {
        self.voice.release(recording_id);
    }

    /// Whether the Voice setting is on (the host adapter allows the mic only then).
    pub fn voice_enabled(&self) -> bool {
        self.voice.is_on()
    }

    /// Whether a voice helper process runs, and how many were started. For tests.
    #[doc(hidden)]
    pub fn voice_processes(&self) -> (bool, usize) {
        self.voice.processes()
    }

    pub(in crate::host) async fn cmd_voice_stop(
        &self,
        session_id: SessionId,
        recording_id: String,
        actions: Vec<VoiceAction>,
        clock: VoiceClock,
    ) -> anyhow::Result<CommandResult> {
        let session = self.session(&session_id)?;
        let s = self.voice.stop(&session, &recording_id, actions, clock).await?;
        Ok(CommandResult::VoiceStopped { recording_id, text: s.text, timeline_md: s.timeline_md, items: s.items })
    }

    pub(in crate::host) fn cmd_voice_end(&self, session_id: SessionId, recording_id: String, state: OutcomeState) -> anyhow::Result<CommandResult> {
        let session = self.session(&session_id)?;
        self.voice.end_with(&session, &recording_id, state)?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) fn cmd_get_voice_status(&self) -> anyhow::Result<CommandResult> {
        Ok(CommandResult::VoiceStatus { status: self.voice.status() })
    }

    pub(in crate::host) async fn cmd_remove_voice_downloads(&self) -> anyhow::Result<CommandResult> {
        self.voice.remove_downloads().await?;
        Ok(CommandResult::Ok)
    }

    /// What a prompt carries of its recordings: the timeline attachments (without the actions the
    /// user left out), the Turn's voice fields, and per recording the exclusions applied.
    pub(in crate::host) fn voice_for_prompt(
        &self,
        session: &crate::session::Session,
        ids: &[String],
        excluded: &[VoiceExcluded],
    ) -> anyhow::Result<PromptVoice> {
        use base64::Engine;
        let mut out = PromptVoice { turn: crate::acp::TurnVoice { ids: ids.to_vec(), timelines: Vec::new() }, ..Default::default() };
        for id in ids {
            let drop: Vec<u32> = excluded.iter().filter(|x| &x.recording_id == id).flat_map(|x| x.actions.iter().copied()).collect();
            let (md, timeline, applied) = self.voice.for_prompt(session, id, &drop)?;
            out.attachments.push(AttachmentInput::Data {
                name: crate::host::voice::TIMELINE_ATTACHMENT.to_owned(),
                mime: "text/markdown".to_owned(),
                data: base64::engine::general_purpose::STANDARD.encode(md),
            });
            out.turn.timelines.push(timeline);
            out.sent.push((id.clone(), applied));
        }
        Ok(out)
    }
}

/// What a prompt carries of its Voice Recordings (`Harness::voice_for_prompt`).
#[derive(Default)]
pub(in crate::host) struct PromptVoice {
    pub attachments: Vec<AttachmentInput>,
    pub turn: crate::acp::TurnVoice,
    /// Per recording, the actions left out (for its outcome).
    pub sent: Vec<(String, Vec<usize>)>,
}
