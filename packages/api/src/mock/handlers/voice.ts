import { describeVoiceAction, formatVoiceTime } from "../../derive/voiceAction";
import { CommandError } from "../../errors";
import type {
   AttachmentInput,
   VoiceAction,
   VoiceExcluded,
   VoiceLive,
   VoiceSettings,
   VoiceState,
   VoiceTimelineItem,
   VoiceTurnTimeline,
} from "../../generated";
import type { VoiceStartOptions } from "../../transport/transport";
import type { MockTransport } from "../mock";
import type { Handlers } from "./types";

// Voice input (ADR 0044) in the browser mock: no audio is decoded. A recording plays a fixed script
// of made-up speech on its live channel; `VoiceStop` returns the words spoken so far and a timeline
// with the UI actions the window sent.

/** What the mock "hears", in audio ms since the start. */
const SCRIPT = [
   { text: "Make this bigger.", start: 400, end: 1600 },
   { text: "Move it next to the notes box.", start: 2200, end: 4200 },
];
/** How long the pretend download takes after voice is turned on. */
const DOWNLOAD_MS = 1500;
const DOWNLOAD_BYTES = 700_000_000;

/** @internal */
export type MockRecording = {
   id: string;
   sessionId: string;
   threadId: string;
   startedAt: number;
   live: (l: VoiceLive) => void;
   timers: ReturnType<typeof setTimeout>[];
   /** Utterances whose final was sent, by index. */
   finals: Set<number>;
   running: boolean;
   samples: number;
   timeline: string | null;
   /** Set at stop: what was said and the actions sent. */
   said: { text: string; start: number }[];
   actions: VoiceAction[];
   durationMs: number;
};

const voiceOn = (mock: MockTransport) =>
   (mock.appSettings.voice as VoiceSettings | null | undefined)?.enabled === true;

const unsupported = () =>
   typeof location !== "undefined" &&
   new URLSearchParams(location.search).get("voice") === "unsupported";

/** The mock's voice state: off, a short pretend download after turning on, then ready. */
export function voiceState(mock: MockTransport, now = Date.now()): VoiceState {
   if (unsupported()) return { type: "Unsupported" };
   if (!voiceOn(mock)) return { type: "Off" };
   const t = mock.voiceSince === null ? DOWNLOAD_MS : now - mock.voiceSince;
   if (t < DOWNLOAD_MS)
      return {
         type: "Downloading",
         done: Math.round((DOWNLOAD_BYTES * t) / DOWNLOAD_MS),
         total: DOWNLOAD_BYTES,
      };
   return { type: "Ready" };
}

/** `Transport.voiceStart` of the mock: plays the script on `live`. */
export function startVoice(
   mock: MockTransport,
   sessionId: string,
   opts: VoiceStartOptions,
   live: (l: VoiceLive) => void,
): string {
   mock.session(sessionId);
   if (voiceState(mock).type !== "Ready")
      throw new CommandError("unavailable", "Voice input is not ready.");
   const id = `rec_mock${++mock.voiceN}`;
   const rec: MockRecording = {
      id,
      sessionId,
      threadId: opts.threadId ?? mock.mainThread(sessionId),
      startedAt: Date.now(),
      live,
      timers: [],
      finals: new Set(),
      running: true,
      samples: 0,
      timeline: null,
      said: [],
      actions: [],
      durationMs: 0,
   };
   const at = (ms: number, l: () => VoiceLive) =>
      rec.timers.push(setTimeout(() => rec.running && rec.live(l()), ms));
   SCRIPT.forEach((u, utt) => {
      at(u.start, () => ({ type: "Vad", speaking: true, t_ms: u.start }));
      const words = u.text.split(" ");
      const step = (u.end - u.start) / words.length;
      words.forEach((_, i) =>
         at(u.start + step * (i + 1), () => ({
            type: "Partial",
            utt,
            text: words.slice(0, i + 1).join(" "),
         })),
      );
      at(u.end, () => ({ type: "Vad", speaking: false, t_ms: u.end }));
      at(u.end + 300, () => {
         rec.finals.add(utt);
         return { type: "Final", utt, text: u.text, lang: "eng" };
      });
   });
   mock.voiceRecordings.set(id, rec);
   return id;
}

function recording(mock: MockTransport, sessionId: string, id: string): MockRecording {
   const rec = mock.voiceRecordings.get(id);
   if (!rec || rec.sessionId !== sessionId)
      throw new CommandError("not_found", `unknown voice recording ${id}`);
   return rec;
}

function end(rec: MockRecording) {
   rec.running = false;
   for (const t of rec.timers) clearTimeout(t);
   rec.timers = [];
}

/** Words (one row per utterance) and actions by time, as the core's timeline lines; `skip`: action indexes left out. */
function timelineItems(rec: MockRecording, skip: number[] = []): VoiceTimelineItem[] {
   return [
      ...rec.said.map((u): VoiceTimelineItem => ({ t_ms: u.start, kind: "speech", text: u.text })),
      ...rec.actions.flatMap((a, i): VoiceTimelineItem[] =>
         skip.includes(i)
            ? []
            : [
                 {
                    t_ms: Math.max(0, Math.floor(a.t_ms)),
                    kind: "action",
                    text: describeVoiceAction(a, { ids: false }),
                    action_kind: a.kind,
                    action: i,
                 },
              ],
      ),
   ].sort((a, b) => a.t_ms - b.t_ms);
}

/** The core's `timeline.md` of these lines. Actions as the Agent gets them: with element ids. */
const timelineMd = (rec: MockRecording, items: VoiceTimelineItem[]) =>
   items
      .map((i) => {
         const action =
            i.action === undefined || i.action === null ? undefined : rec.actions[i.action];
         const text = action ? describeVoiceAction(action) : i.text;
         return `[${formatVoiceTime(i.t_ms)}] ${i.kind === "speech" ? `"${text}"` : `→ ${text}`}`;
      })
      .join("\n");

/**
 * The stopped recordings a prompt carries, as the core: the timeline goes as an attachment without the
 * actions the user left out, and the Turn gets each one's rows (`TurnStarted.voice_timelines`).
 */
export function voiceForPrompt(
   mock: MockTransport,
   sessionId: string,
   ids: string[],
   excluded: VoiceExcluded[] = [],
): { attachments: AttachmentInput[]; timelines: VoiceTurnTimeline[] } {
   const attachments: AttachmentInput[] = [];
   const timelines: VoiceTurnTimeline[] = [];
   for (const id of ids) {
      const rec = recording(mock, sessionId, id);
      if (rec.running || rec.timeline === null)
         throw new CommandError("conflict", `voice recording ${id} is not stopped`);
      const skip = [
         ...new Set(excluded.filter((x) => x.recording_id === id).flatMap((x) => x.actions ?? [])),
      ].filter((i) => i < rec.actions.length);
      const items = timelineItems(rec, skip);
      attachments.push({
         type: "data",
         name: "voice-timeline.md",
         mime: "text/markdown",
         data: btoa(unescape(encodeURIComponent(timelineMd(rec, items)))),
      });
      timelines.push({
         recording_id: id,
         duration_ms: rec.durationMs,
         words: items
            .filter((i) => i.kind === "speech")
            .reduce((n, i) => n + i.text.split(/\s+/).filter(Boolean).length, 0),
         actions: items.filter((i) => i.kind === "action").length,
         ...(skip.length > 0 && { excluded: skip.length }),
         items,
      });
   }
   return { attachments, timelines };
}

export const voiceHandlers = {
   VoiceStop: (mock, cmd) => {
      const rec = recording(mock, cmd.session_id, cmd.recording_id);
      if (!rec.running) throw new CommandError("conflict", "this recording already ended");
      const elapsed = Date.now() - rec.startedAt;
      end(rec);
      // What was spoken until now; an utterance still running is finished, as the helper does.
      const said = SCRIPT.filter((u) => u.start <= elapsed);
      said.forEach((u, utt) => {
         if (!rec.finals.has(utt)) rec.live({ type: "Final", utt, text: u.text, lang: "eng" });
      });
      const actions = cmd.actions ?? [];
      rec.said = said;
      rec.actions = actions;
      rec.durationMs = Math.round(elapsed);
      const items = timelineItems(rec);
      rec.timeline = timelineMd(rec, items);
      const text = said.map((u) => u.text).join(" ");
      mock.emit(
         rec.sessionId,
         {
            type: "VoiceRecorded",
            recording_id: rec.id,
            surface: null,
            duration_ms: Math.round(elapsed),
            utterances: said.length,
            words: text ? text.split(" ").length : 0,
            actions: actions.length,
            model_id: "mock",
         },
         rec.threadId,
      );
      return {
         type: "VoiceStopped",
         recording_id: rec.id,
         text,
         timeline_md: rec.timeline,
         items,
      };
   },
   VoiceCancel: (mock, cmd) => {
      end(recording(mock, cmd.session_id, cmd.recording_id));
      return { type: "Ok" };
   },
   VoiceDiscard: (mock, cmd) => {
      end(recording(mock, cmd.session_id, cmd.recording_id));
      return { type: "Ok" };
   },
   GetVoiceStatus: (mock) => {
      const state = voiceState(mock);
      return {
         type: "VoiceStatus",
         status: { state, installed: state.type === "Ready", download_bytes: DOWNLOAD_BYTES },
      };
   },
   RemoveVoiceDownloads: (mock) => {
      if (voiceOn(mock))
         throw new CommandError("conflict", "Turn voice input off before removing its downloads.");
      return { type: "Ok" };
   },
} satisfies Partial<Handlers>;
