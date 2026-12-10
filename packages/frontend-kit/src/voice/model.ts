import type { VoiceLive } from "@harness/api";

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
export type VoiceResult = { recordingId: string; text: string; durationMs: number };

export type VoiceModel = {
   phase: VoicePhase;
   recordingId: string | null;
   /** Final text by utterance. */
   finals: Record<number, string>;
   /** Live text by utterance, until its final comes. */
   partials: Record<number, string>;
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
   | { type: "chunk"; rms: number; ms: number }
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
         if (l.type === "Partial") {
            if (m.finals[l.utt] !== undefined) return m;
            return { ...m, partials: { ...m.partials, [l.utt]: l.text } };
         }
         if (l.type === "Final") {
            const { [l.utt]: _, ...partials } = m.partials;
            return { ...m, finals: { ...m.finals, [l.utt]: l.text }, partials };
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
         };
      }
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

const joined = (r: Record<number, string>) =>
   Object.keys(r)
      .map(Number)
      .sort((a, b) => a - b)
      .map((k) => r[k]?.trim() ?? "")
      .filter(Boolean)
      .join(" ");

/** The live text: final words (solid) and words still changing (dimmed). */
export const liveText = (m: VoiceModel) => ({
   final: joined(m.finals),
   partial: joined(m.partials),
});

/** Words in `text`. */
export const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** `0:04`, `1:15`. */
export function formatVoiceDuration(ms: number): string {
   const s = Math.max(0, Math.round(ms / 1000));
   return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
