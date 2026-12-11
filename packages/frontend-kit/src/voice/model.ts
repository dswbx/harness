import {
   describeVoiceAction,
   type VoiceAction,
   type VoiceLive,
   type VoiceTimelineItem,
} from "@harness/api";

// The state of a prompt box's voice input (ADR 0044), as a pure reducer:
// idle → starting → recording → stopping → done, or error. From done, error or idle a new start is allowed.

/** Below this RMS (0..1) a chunk counts as quiet. */
export const SILENCE_RMS = 0.002;
/** Quiet this long while recording shows the "no sound" hint; recording goes on. */
export const SILENCE_HINT_MS = 1500;

export type VoiceErrorKind = "permission" | "off" | "unsupported" | "failed";
export type VoiceError = { kind: VoiceErrorKind; message: string };

export type VoicePhase = "idle" | "starting" | "recording" | "stopping" | "done" | "error";

/** A stopped recording: the text went into the editor, the chip holds the id. */
export type VoiceResult = {
   recordingId: string;
   text: string;
   durationMs: number;
   /** UI actions recorded with it (without the note on dropped ones). */
   actions: number;
   /** What the Agent gets with the message (`voice-timeline.md`). */
   timelineMd: string;
   /** Its lines: what was said between actions, and each action. */
   items: VoiceTimelineItem[];
};

export type VoiceModel = {
   phase: VoicePhase;
   recordingId: string | null;
   /** Final text by utterance. */
   finals: Record<number, string>;
   /** Live text by utterance, until its final comes. */
   partials: Record<number, string>;
   /**
    * Audio ms where each utterance started, from the last speech start (`Vad`) before its first text. The
    * live channel has no word times: actions are placed between utterances by this.
    */
   uttStart: Record<number, number>;
   /** The last speech start not yet taken by an utterance. */
   speechAt: number | null;
   /** The UI actions so far, in order of time (audio ms). */
   actions: VoiceAction[];
   /** What the action sources say is active now (a panel, a selection). */
   context: string | null;
   /** RMS of the last chunk, 0..1. */
   level: number;
   /** Audio ms of quiet in a row. */
   quietMs: number;
   /** Quiet for `SILENCE_HINT_MS`: the mic may be muted or the wrong device. */
   silent: boolean;
   /** Audio ms captured. */
   audioMs: number;
   /** A problem the recording survived (a lost chunk, a helper error on the live channel). */
   warning: string | null;
   error: VoiceError | null;
   result: VoiceResult | null;
};

export type VoiceEvent =
   | { type: "start" }
   | { type: "started"; recordingId: string }
   | { type: "live"; live: VoiceLive }
   | { type: "chunk"; rms: number; ms: number; context?: string | null }
   | { type: "actions"; actions: VoiceAction[] }
   | { type: "warn"; message: string }
   | { type: "stop" }
   | { type: "stopped"; result: VoiceResult }
   | { type: "cancel" }
   | { type: "fail"; error: VoiceError };

export const initialVoice: VoiceModel = {
   phase: "idle",
   recordingId: null,
   finals: {},
   partials: {},
   uttStart: {},
   speechAt: null,
   actions: [],
   context: null,
   level: 0,
   quietMs: 0,
   silent: false,
   audioMs: 0,
   warning: null,
   error: null,
   result: null,
};

/** Starting, recording or stopping: the mic or the helper is busy. */
export const isActive = (p: VoicePhase) =>
   p === "starting" || p === "recording" || p === "stopping";

export function voiceReducer(m: VoiceModel, e: VoiceEvent): VoiceModel {
   switch (e.type) {
      case "start":
         return isActive(m.phase) ? m : { ...initialVoice, phase: "starting" };
      case "started":
         return m.phase === "starting"
            ? { ...m, phase: "recording", recordingId: e.recordingId }
            : m;
      case "live": {
         if (!isActive(m.phase)) return m;
         const l = e.live;
         if (l.type === "Vad") return l.speaking ? { ...m, speechAt: l.t_ms } : m;
         if (l.type === "Partial") {
            if (m.finals[l.utt] !== undefined) return m;
            return { ...m, ...started(m, l.utt), partials: { ...m.partials, [l.utt]: l.text } };
         }
         if (l.type === "Final") {
            const { [l.utt]: _, ...partials } = m.partials;
            return {
               ...m,
               ...started(m, l.utt),
               finals: { ...m.finals, [l.utt]: l.text },
               partials,
            };
         }
         if (l.type === "Error") return { ...m, warning: l.message };
         return m;
      }
      case "chunk": {
         if (!isActive(m.phase)) return m;
         const quietMs = e.rms < SILENCE_RMS ? m.quietMs + e.ms : 0;
         return {
            ...m,
            level: e.rms,
            quietMs,
            silent: quietMs >= SILENCE_HINT_MS,
            audioMs: m.audioMs + e.ms,
            ...(e.context !== undefined && { context: e.context }),
         };
      }
      case "actions":
         return isActive(m.phase) ? { ...m, actions: e.actions } : m;
      case "warn":
         return isActive(m.phase) ? { ...m, warning: e.message } : m;
      case "stop":
         return m.phase === "recording" ? { ...m, phase: "stopping" } : m;
      case "stopped":
         return m.phase === "stopping" || m.phase === "recording"
            ? { ...m, phase: "done", result: e.result, level: 0, silent: false }
            : m;
      case "cancel":
         return initialVoice;
      case "fail":
         return { ...initialVoice, phase: "error", error: e.error };
   }
}

/** The start of utterance `utt` once its first text comes: the last speech start, never before an earlier one. */
function started(m: VoiceModel, utt: number): Pick<VoiceModel, "uttStart" | "speechAt"> {
   if (m.uttStart[utt] !== undefined) return m;
   const t = Math.max(m.speechAt ?? m.audioMs, ...Object.values(m.uttStart));
   return { uttStart: { ...m.uttStart, [utt]: t }, speechAt: null };
}

/** One piece of the live text: an utterance's words (final, or still changing) or a UI action. */
export type LiveItem =
   | { type: "words"; utt: number; text: string; final: boolean }
   | { type: "action"; action: VoiceAction; text: string };

/**
 * The live text in order of audio time: each action goes after the utterances that started at or before
 * it (as the timeline puts it after the last word that started before it, but per utterance).
 */
export function liveItems(m: VoiceModel): LiveItem[] {
   const utts = [
      ...new Set([...Object.keys(m.finals), ...Object.keys(m.partials)].map(Number)),
   ].sort((a, b) => a - b);
   const words: (LiveItem & { type: "words" })[] = [];
   const starts: number[] = [];
   for (const utt of utts) {
      const final = m.finals[utt] !== undefined;
      const text = (final ? m.finals[utt] : m.partials[utt])?.trim() ?? "";
      if (!text) continue;
      words.push({ type: "words", utt, text, final });
      starts.push(m.uttStart[utt] ?? starts.at(-1) ?? 0);
   }
   const out: LiveItem[] = [];
   let wi = 0;
   for (const action of m.actions) {
      while (wi < words.length && starts[wi]! <= action.t_ms) out.push(words[wi++]!);
      out.push({ type: "action", action, text: describeVoiceAction(action, { ids: false }) });
   }
   out.push(...words.slice(wi));
   return out;
}

/** Words in `text`. */
export const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** `0:04`, `1:15`. */
export function formatVoiceDuration(ms: number): string {
   const s = Math.max(0, Math.round(ms / 1000));
   return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
