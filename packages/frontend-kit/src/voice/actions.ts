import type { VoiceAction, VoiceLabel, VoiceSurface } from "@harness/api";

// What a Frontend tells a Voice Recording (ADR 0044): UI actions while the user speaks, and the words on
// screen (labels) the speech model should prefer. Sources register per surface; the kit asks them when a
// recording starts. Nothing registers yet (phase P4 adds the chat and canvas sources).

/** A UI action as a source reports it: times in `performance.now()` ms (default: now). */
export type ActionInput = Omit<VoiceAction, "t_ms" | "end_ms" | "perf_ms"> & {
   at?: number;
   end?: number;
};

/** Called when a recording starts with `emit`; returns the function that stops listening. */
export type ActionSource = (emit: (a: ActionInput) => void) => () => void;

/** The words and labels on screen now. */
export type HotwordSource = () => { hotwords?: string[]; labels?: VoiceLabel[] };

const actionSources = new Map<VoiceSurface, Set<ActionSource>>();
const hotwordSources = new Map<VoiceSurface, Set<HotwordSource>>();

function add<T>(map: Map<VoiceSurface, Set<T>>, surface: VoiceSurface, v: T): () => void {
   let set = map.get(surface);
   if (!set) map.set(surface, (set = new Set()));
   set.add(v);
   return () => void set.delete(v);
}

/** Adds a source of UI actions for recordings on `surface`. Returns the function that removes it. */
export const registerActionSource = (surface: VoiceSurface, source: ActionSource) =>
   add(actionSources, surface, source);

/** Adds a source of words on screen for recordings on `surface`. Returns the function that removes it. */
export const registerHotwords = (surface: VoiceSurface, source: HotwordSource) =>
   add(hotwordSources, surface, source);

/** The words and labels of all sources of `surface`, without repeats. */
export function collectHotwords(surface: VoiceSurface): {
   hotwords: string[];
   labels: VoiceLabel[];
} {
   const words = new Set<string>();
   const labels = new Map<string, VoiceLabel>();
   for (const src of hotwordSources.get(surface) ?? []) {
      const r = src();
      for (const w of r.hotwords ?? []) if (w.trim()) words.add(w.trim());
      for (const l of r.labels ?? []) labels.set(`${l.id ?? ""}\u0000${l.label}`, l);
   }
   return { hotwords: [...words], labels: [...labels.values()] };
}

/**
 * Listens to all action sources of `surface` until `stop`, which returns the actions in audio ms (through
 * `toAudioMs`, the recording's clock), in order of time.
 */
export function recordActions(
   surface: VoiceSurface,
   toAudioMs: (perf: number) => number,
): { stop(): VoiceAction[] } {
   const actions: VoiceAction[] = [];
   const emit = ({ at, end, ...a }: ActionInput) => {
      const perf = at ?? performance.now();
      actions.push({
         ...a,
         t_ms: Math.round(toAudioMs(perf)),
         ...(end !== undefined && { end_ms: Math.round(toAudioMs(end)) }),
         perf_ms: perf,
      });
   };
   const offs = [...(actionSources.get(surface) ?? [])].map((src) => src(emit));
   return {
      stop() {
         for (const off of offs) off();
         return actions.sort((a, b) => a.t_ms - b.t_ms);
      },
   };
}
