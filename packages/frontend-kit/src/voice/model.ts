import {
   describeVoiceAction,
   type VoiceAction,
   type VoiceLive,
   type VoiceTimelineItem,
} from "@harness/api";

// The state of a prompt box's voice input (ADR 0047), as a pure reducer:
// idle → starting → recording → stopping → done, or error. From done, error or idle a new start is allowed.

/** Below this RMS (0..1) a chunk counts as quiet. */
export const SILENCE_RMS = 0.002;
/**
 * Quiet this long while recording shows the "no sound" hint; recording goes on. Speech heard (a speech
 * start, live text) resets the quiet time, and while the VAD hears speech nothing counts as quiet: a
 * very low mic level can still be speech.
 */
export const SILENCE_HINT_MS = 1500;
/**
 * The mic counts as live once a chunk is not all zeros. A Bluetooth headset (AirPods) gives exact zeros
 * for about 2 s while macOS switches it to headset mode: words said then are lost, so the prompt box
 * says "Starting the mic…" until then. Any other mic gives some room noise from the first chunk. A mic
 * that stays at zero counts as live after this much audio, with the "no sound" hint.
 */
export const MIC_WAIT_MS = 3000;

export type VoiceErrorKind = "permission" | "off" | "unsupported" | "failed";
export type VoiceError = { kind: VoiceErrorKind; message: string };

export type VoicePhase = "idle" | "starting" | "recording" | "stopping" | "done" | "error";

/** A stopped recording: its words and action chips go into the editor. */
export type VoiceResult = {
   recordingId: string;
   text: string;
   /** The lines of its timeline: what was said between actions, and each action. */
   items: VoiceTimelineItem[];
};

export type VoiceModel = {
   phase: VoicePhase;
   /** Final text by utterance. */
   finals: Record<number, string>;
   /** Live text by utterance, until its final comes. */
   partials: Record<number, string>;
   /**
    * Audio ms where each utterance started, from the last speech start (`Vad`) before its first text. The
    * live channel has no word times: an action without an anchor goes between utterances by this.
    */
   uttStart: Record<number, number>;
   /** The last speech start not yet taken by an utterance. */
   speechAt: number | null;
   /** Audio ms where the VAD last heard speech end (0 before any speech); null while it hears speech. */
   speechEnd: number | null;
   /** The UI actions so far, in order of time (audio ms). */
   actions: VoiceAction[];
   /**
    * Where each action showed up in the live text, by `actionKey`: inside an utterance (after `words`
    * of its words, as they were shown when the action came), or null (between utterances, by `uttStart`).
    */
   anchors: Record<string, VoiceAnchor | null>;
   /** What the action sources say is active now (a panel, a selection). */
   context: string | null;
   /** The mic gives sound (see `MIC_WAIT_MS`). Until then the live text says "Starting the mic…". */
   micLive: boolean;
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
};

/** An action inside utterance `utt`: after its first `words` words. */
export type VoiceAnchor = { utt: number; words: number };

export type VoiceEvent =
   | { type: "start" }
   | { type: "started" }
   | { type: "live"; live: VoiceLive }
   | { type: "chunk"; rms: number; ms: number; context?: string | null }
   | { type: "actions"; actions: VoiceAction[] }
   | { type: "warn"; message: string }
   | { type: "stop" }
   | { type: "stopped" }
   | { type: "cancel" }
   | { type: "fail"; error: VoiceError };

export const initialVoice: VoiceModel = {
   phase: "idle",
   finals: {},
   partials: {},
   uttStart: {},
   speechAt: null,
   speechEnd: 0,
   actions: [],
   anchors: {},
   context: null,
   micLive: false,
   level: 0,
   quietMs: 0,
   silent: false,
   audioMs: 0,
   warning: null,
   error: null,
};

/** Starting, recording or stopping: the mic or the helper is busy. */
export const isActive = (p: VoicePhase) =>
   p === "starting" || p === "recording" || p === "stopping";

export function voiceReducer(m: VoiceModel, e: VoiceEvent): VoiceModel {
   switch (e.type) {
      case "start":
         return isActive(m.phase) ? m : { ...initialVoice, phase: "starting" };
      case "started":
         return m.phase === "starting" ? { ...m, phase: "recording" } : m;
      case "live": {
         if (!isActive(m.phase)) return m;
         const l = e.live;
         if (l.type === "Vad")
            return l.speaking
               ? { ...m, ...heard, speechAt: l.t_ms, speechEnd: null }
               : { ...m, speechEnd: l.t_ms };
         if (l.type === "Partial") {
            if (m.finals[l.utt] !== undefined) return m;
            return {
               ...m,
               ...heard,
               ...started(m, l.utt),
               partials: { ...m.partials, [l.utt]: l.text },
            };
         }
         if (l.type === "Final") {
            const { [l.utt]: _, ...partials } = m.partials;
            return {
               ...m,
               ...heard,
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
         if (!m.micLive && e.rms === 0) {
            // The mic is still starting: not quiet yet, unless it stays at zero too long.
            const audioMs = m.audioMs + e.ms;
            const live = audioMs >= MIC_WAIT_MS;
            return {
               ...m,
               level: 0,
               micLive: live,
               quietMs: live ? audioMs : 0,
               silent: live,
               audioMs,
               ...(e.context !== undefined && { context: e.context }),
            };
         }
         // While the VAD hears speech, a low level is a quiet mic, not a silent one.
         const quiet = e.rms < SILENCE_RMS && m.speechEnd !== null;
         const quietMs = quiet ? m.quietMs + e.ms : 0;
         return {
            ...m,
            micLive: true,
            level: e.rms,
            quietMs,
            silent: quietMs >= SILENCE_HINT_MS,
            audioMs: m.audioMs + e.ms,
            ...(e.context !== undefined && { context: e.context }),
         };
      }
      case "actions":
         return isActive(m.phase)
            ? { ...m, actions: e.actions, anchors: anchored(m, e.actions) }
            : m;
      case "warn":
         return isActive(m.phase) ? { ...m, warning: e.message } : m;
      case "stop":
         return m.phase === "recording" ? { ...m, phase: "stopping" } : m;
      case "stopped":
         return m.phase === "stopping" || m.phase === "recording"
            ? { ...m, phase: "done", level: 0, silent: false }
            : m;
      case "cancel":
         return initialVoice;
      case "fail":
         return { ...initialVoice, phase: "error", error: e.error };
   }
}

/** Speech was heard: the quiet time starts again. */
const heard = { quietMs: 0, silent: false, micLive: true } as const;

/** What tells one action from another while a recording runs (its time can change, its start cannot). */
const actionKey = (a: VoiceAction) => `${a.kind}@${a.perf_ms ?? a.t_ms}`;

/**
 * The anchors with those of new actions. A new action that came while an utterance still had live
 * text, and after that utterance started (and before its speech ended), goes after the words shown now.
 */
function anchored(m: VoiceModel, actions: VoiceAction[]): VoiceModel["anchors"] {
   const utt = Math.max(-1, ...Object.keys(m.partials).map(Number));
   const words = utt >= 0 ? wordCount(m.partials[utt] ?? "") : 0;
   const start = m.uttStart[utt] ?? 0;
   const ended = m.speechEnd !== null && m.speechEnd >= start ? m.speechEnd : null;
   let anchors = m.anchors;
   for (const a of actions) {
      const key = actionKey(a);
      if (key in anchors) continue;
      const inside = words > 0 && a.t_ms >= start && (ended === null || a.t_ms < ended);
      anchors = { ...anchors, [key]: inside ? { utt, words } : null };
   }
   return anchors;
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
 * The live text in order of audio time. An action anchored in an utterance splits its words where it
 * came (after fewer words, if the text has fewer by now). Each other action goes after the utterances
 * that started at or before it (as the timeline puts it after the last word that started before it,
 * but per utterance).
 */
export function liveItems(m: VoiceModel): LiveItem[] {
   const utts = [
      ...new Set([...Object.keys(m.finals), ...Object.keys(m.partials)].map(Number)),
   ].sort((a, b) => a - b);
   const texts = new Map<number, { text: string; final: boolean }>();
   for (const utt of utts) {
      const final = m.finals[utt] !== undefined;
      const text = (final ? m.finals[utt] : m.partials[utt])?.trim() ?? "";
      if (text) texts.set(utt, { text, final });
   }
   const chip = (action: VoiceAction): LiveItem => ({
      type: "action",
      action,
      text: describeVoiceAction(action, { ids: false }),
   });
   const inside = new Map<number, { action: VoiceAction; words: number }[]>();
   const between: VoiceAction[] = [];
   for (const action of m.actions) {
      const a = m.anchors[actionKey(action)];
      if (a && texts.has(a.utt))
         inside.set(a.utt, [...(inside.get(a.utt) ?? []), { action, ...a }]);
      else between.push(action);
   }
   const out: LiveItem[] = [];
   let bi = 0;
   let last = 0;
   for (const [utt, { text, final }] of texts) {
      const start = m.uttStart[utt] ?? last;
      last = start;
      while (bi < between.length && between[bi]!.t_ms < start) out.push(chip(between[bi++]!));
      const words = text.split(/\s+/);
      let from = 0;
      for (const a of (inside.get(utt) ?? []).sort((x, y) => x.words - y.words)) {
         const to = Math.min(a.words, words.length);
         if (to > from)
            out.push({ type: "words", utt, text: words.slice(from, to).join(" "), final });
         from = Math.max(from, to);
         out.push(chip(a.action));
      }
      if (from < words.length)
         out.push({ type: "words", utt, text: words.slice(from).join(" "), final });
   }
   while (bi < between.length) out.push(chip(between[bi++]!));
   return out;
}

/** Words in `text`. */
export const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** `0:04`, `1:15`. */
export function formatVoiceDuration(ms: number): string {
   const s = Math.max(0, Math.round(ms / 1000));
   return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
