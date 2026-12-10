import type { Action } from "../actions/types";
import type { Word } from "../ws";

export type TimelineItem =
  | { type: "word"; word: Word; partial?: boolean }
  | { type: "action"; action: Action };

/**
 * Merge words and actions by time. An action goes after the last word
 * whose startMs <= action.tMs. Stable for equal times.
 */
export function mergeTimeline(
  words: (Word & { partial?: boolean })[],
  actions: Action[],
): TimelineItem[] {
  const ws = [...words].sort((a, b) => a.startMs - b.startMs);
  const as = [...actions].sort((a, b) => a.tMs - b.tMs);
  const out: TimelineItem[] = [];
  let wi = 0;
  for (const action of as) {
    while (wi < ws.length && ws[wi].startMs <= action.tMs) {
      out.push({ type: "word", word: ws[wi], partial: ws[wi].partial });
      wi++;
    }
    out.push({ type: "action", action });
  }
  while (wi < ws.length) {
    out.push({ type: "word", word: ws[wi], partial: ws[wi].partial });
    wi++;
  }
  return out;
}
