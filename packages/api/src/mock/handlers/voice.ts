import { CommandError } from "../../errors";
import type {
   AttachmentInput,
   VoiceAction,
   VoiceLive,
   VoiceSettings,
   VoiceState,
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

const clock = (ms: number) => {
   const s = ms / 1000;
   return `${String(Math.floor(s / 60)).padStart(2, "0")}:${(s % 60).toFixed(1).padStart(4, "0")}`;
};

const signed = (n: number) => (n > 0 ? `+${n}` : n === 0 ? "+0" : `${n}`);

/** An action as the core's `describe_action` writes it (the main kinds; others generic). */
function describe(a: VoiceAction): string {
   if (a.text?.trim()) return a.text;
   const t = a.target ?? {};
   const d = (a.detail ?? {}) as Record<string, unknown>;
   const ref = t.id ? ` (#${t.id})` : "";
   const label = `"${t.label ?? ""}"`;
   const n = (k: string) => Number(d[k]);
   switch (a.kind) {
      case "panel.open":
         return `opened panel ${label}`;
      case "row.select":
         return `selected row ${label}${ref}`;
      case "text.select":
         return `selected text "${d.text ?? ""}" in ${label}`;
      case "message.select":
         return d.text
            ? `selected text "${d.text}" in message ${label}`
            : `selected message ${label}`;
      case "el.select":
      case "el.deselect":
      case "el.hover":
         return `${{ "el.select": "selected", "el.deselect": "deselected", "el.hover": "hover" }[a.kind]} ${t.type ?? ""} ${label}${ref}`;
      case "el.move":
         return `moved #${t.id} (${signed(n("toX") - n("fromX"))}, ${signed(n("toY") - n("fromY"))})`;
      case "el.edit":
         return `edited #${t.id} label "${d.before ?? ""}" -> "${d.after ?? ""}"`;
      case "el.color":
         return `colored #${t.id} ${d.from ?? ""} -> ${d.to ?? ""}`;
      case "el.delete":
         return `deleted ${t.type ?? ""} ${label} (#${t.id})`;
      default:
         return `${a.kind}${t.type ? ` ${t.type}` : ""}${t.label ? ` ${label}` : ""}${ref}`;
   }
}

/** Words and actions by time, as the core's `timeline.md`. */
function timeline(said: { text: string; start: number }[], actions: VoiceAction[]): string {
   const rows = [
      ...said.map((u) => ({ t: u.start, line: `"${u.text}"` })),
      ...actions.map((a) => ({ t: a.t_ms, line: `→ ${describe(a)}` })),
   ].sort((a, b) => a.t - b.t);
   return rows.map((r) => `[${clock(r.t)}] ${r.line}`).join("\n");
}

/** The stopped recordings a prompt carries, as the core: the timeline goes as an attachment. */
export function voiceAttachments(
   mock: MockTransport,
   sessionId: string,
   ids: string[],
): AttachmentInput[] {
   return ids.map((id) => {
      const rec = recording(mock, sessionId, id);
      if (rec.running || rec.timeline === null)
         throw new CommandError("conflict", `voice recording ${id} is not stopped`);
      return {
         type: "data",
         name: "voice-timeline.md",
         mime: "text/markdown",
         data: btoa(unescape(encodeURIComponent(rec.timeline))),
      };
   });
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
      rec.timeline = timeline(said, actions);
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
