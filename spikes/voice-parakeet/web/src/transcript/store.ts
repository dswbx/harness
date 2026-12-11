import { createStore } from "../store";
import type { ServerMsg, Word } from "../ws";

type Final = Extract<ServerMsg, { type: "final" }>;
type Partial = Extract<ServerMsg, { type: "partial" }>;

export type Utterance = Final & { vadEndMs: number | null; eouMs: number | null };

export type TranscriptState = {
  ready: Extract<ServerMsg, { type: "ready" }> | null;
  speaking: boolean;
  partial: Partial | null;
  finals: Utterance[];
  vadEnds: number[];
  eous: number[];
  log: { at: number; msg: ServerMsg }[];
  lastPartialDecodeMs: number | null;
  lastFinalDecodeMs: number | null;
  rtf: number | null;
  stopped: Extract<ServerMsg, { type: "stopped" }> | null;
  error: string | null;
};

const empty = (): TranscriptState => ({
  ready: null,
  speaking: false,
  partial: null,
  finals: [],
  vadEnds: [],
  eous: [],
  log: [],
  lastPartialDecodeMs: null,
  lastFinalDecodeMs: null,
  rtf: null,
  stopped: null,
  error: null,
});

export const transcriptStore = createStore<TranscriptState>(empty());

/** Clear per-recording data, keep the server's ready info. */
export function resetTranscript() {
  transcriptStore.set((s) => ({ ...empty(), ready: s.ready }));
}

/** Nearest event time at or after `endMs`, within 5 s. */
function nearest(list: number[], endMs: number): number | null {
  let best: number | null = null;
  for (const t of list) if (t >= endMs - 300 && t - endMs < 5000 && (best === null || t < best)) best = t;
  return best;
}

export function applyServerMsg(m: ServerMsg) {
  transcriptStore.set((s) => {
    const log = [...s.log.slice(-399), { at: Date.now(), msg: m }];
    switch (m.type) {
      case "ready":
        return { ...s, ready: m, log };
      case "vad":
        return {
          ...s,
          speaking: m.speaking,
          vadEnds: m.speaking ? s.vadEnds : [...s.vadEnds, m.tMs],
          log,
        };
      case "partial":
        return { ...s, partial: m, lastPartialDecodeMs: m.decodeMs, log };
      case "eou":
        return { ...s, eous: [...s.eous, m.tMs], log };
      case "final": {
        const dur = m.endMs - m.startMs;
        const u: Utterance = {
          ...m,
          vadEndMs: nearest(s.vadEnds, m.endMs),
          eouMs: nearest(s.eous, m.endMs),
        };
        return {
          ...s,
          finals: [...s.finals, u],
          partial: s.partial && s.partial.utt === m.utt ? null : s.partial,
          lastFinalDecodeMs: m.decodeMs,
          rtf: dur > 0 ? m.decodeMs / dur : s.rtf,
          log,
        };
      }
      case "stopped":
        return { ...s, stopped: m, speaking: false, partial: null, log };
      case "error":
        return { ...s, error: m.message, log };
    }
  });
}

export function allWords(s: TranscriptState): (Word & { partial?: boolean })[] {
  const out: (Word & { partial?: boolean })[] = s.finals.flatMap((f) => f.words);
  if (s.partial) out.push(...s.partial.words.map((w) => ({ ...w, partial: true })));
  return out;
}
