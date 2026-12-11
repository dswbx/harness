import type { VoiceExcluded, VoiceTimelineItem } from "@harness/api";
import { useSyncExternalStore } from "react";

/** A stopped Voice Recording waiting in a prompt box: sent with the next message unless removed. */
export type VoiceChipItem = {
   recordingId: string;
   durationMs: number;
   words: number;
   /** UI actions recorded with it. */
   actions?: number;
   /** What the Agent gets with the message (`voice-timeline.md`), before any exclusions. */
   timeline?: string;
   /** The timeline's lines, for the review strip (empty from an older core). */
   items?: VoiceTimelineItem[];
   /** Actions the user unticked (`VoiceTimelineItem.action`): left out of what the Agent gets. */
   excluded?: number[];
};

/** Action rows of a recording, and how many of them go with the message. */
export function actionCounts(item: VoiceChipItem): { total: number; sent: number } {
   const actions = (item.items ?? []).filter((i) => i.kind === "action");
   if (!item.items?.length) return { total: item.actions ?? 0, sent: item.actions ?? 0 };
   const out = new Set(item.excluded ?? []);
   return {
      total: actions.length,
      sent: actions.filter((a) => a.action == null || !out.has(a.action)).length,
   };
}

/** The unticked actions of a message's recordings, for `Prompt.voice_excluded`. */
export const voiceExcluded = (items: VoiceChipItem[] | undefined): VoiceExcluded[] =>
   (items ?? [])
      .filter((c) => c.excluded?.length)
      .map((c) => ({ recording_id: c.recordingId, actions: c.excluded ?? [] }));

// Per composer (`composerKey`), outside React: a chip outlives switching to another Session and back.
// Not stored: after a reload the recording's outcome stays open in its Voice Bundle.
const EMPTY: VoiceChipItem[] = [];
const byKey = new Map<string, VoiceChipItem[]>();
const listeners = new Set<() => void>();

export const getVoiceChips = (key: string) => byKey.get(key) ?? EMPTY;

export function setVoiceChips(key: string, list: VoiceChipItem[]) {
   if (list.length) byKey.set(key, list);
   else byKey.delete(key);
   for (const l of listeners) l();
}

function subscribe(cb: () => void) {
   listeners.add(cb);
   return () => void listeners.delete(cb);
}

export const useVoiceChips = (key: string) =>
   useSyncExternalStore(subscribe, () => getVoiceChips(key));
