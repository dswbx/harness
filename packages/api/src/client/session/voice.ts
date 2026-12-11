import { CommandError } from "../../errors";
import type { Transport } from "../../transport/transport";
import { expectResult, run } from "../expect";
import type { SessionApi } from "../session";

type Voice = Pick<
   SessionApi,
   "voiceStart" | "voiceAudio" | "voiceStop" | "voiceCancel" | "voiceDiscard"
>;

const noVoice = () => new CommandError("unavailable", "Voice input does not work in this window.");

/** Voice Recordings of the Session (ADR 0044). */
export const voiceApi = (transport: Transport, sessionId: string): Voice => ({
   voiceStart: (opts, onLive) =>
      transport.voiceStart
         ? transport.voiceStart(sessionId, opts, onLive)
         : Promise.reject(noVoice()),
   voiceAudio: (recordingId, firstSample, pcm) =>
      transport.voiceAudio
         ? transport.voiceAudio(recordingId, firstSample, pcm)
         : Promise.reject(noVoice()),
   voiceStop: async (recordingId, actions = [], clock = {}) => {
      const r = await expectResult(
         transport,
         { type: "VoiceStop", session_id: sessionId, recording_id: recordingId, actions, clock },
         "VoiceStopped",
      );
      return {
         recording_id: r.recording_id,
         text: r.text,
         timeline_md: r.timeline_md,
         items: r.items ?? [],
      };
   },
   voiceCancel: (recordingId) =>
      run(transport, { type: "VoiceCancel", session_id: sessionId, recording_id: recordingId }),
   voiceDiscard: (recordingId) =>
      run(transport, { type: "VoiceDiscard", session_id: sessionId, recording_id: recordingId }),
});
