import type { VoiceTimelineItem } from "@harness/api";
import { useSyncExternalStore } from "react";

/** A stopped Voice Recording waiting in a prompt box: sent with the next message unless removed. */
export type VoiceChipItem = {
   recordingId: string;
   durationMs: number;
   words: number;
   /** UI actions recorded with it. */
   actions?: number;
   /** What the Agent gets with the message (`voice-timeline.md`). */
   timeline?: string;
   /** The timeline's lines, for the timeline popover of its chip (empty from an older core). */
   items?: VoiceTimelineItem[];
};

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
