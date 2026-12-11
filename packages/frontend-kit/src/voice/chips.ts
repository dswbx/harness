import type { VoiceTimelineItem } from "@harness/api";

/**
 * A stopped Voice Recording waiting in a prompt box: its words and action chips are in the editor, and
 * it is sent with the next message. (The name stays from when it showed as a chip in the footer; a
 * pending message holds it.)
 */
export type VoiceChipItem = {
   recordingId: string;
   durationMs: number;
   words: number;
   /** UI actions recorded with it. */
   actions?: number;
   /** What the Agent gets with the message (`voice-timeline.md`). */
   timeline?: string;
   /** The timeline's lines (empty from an older core). */
   items?: VoiceTimelineItem[];
};

// Per composer (`composerKey`), outside React: a recording outlives switching to another Session and
// back. Not stored: after a reload the recording's outcome stays open in its Voice Bundle.
const EMPTY: VoiceChipItem[] = [];
const byKey = new Map<string, VoiceChipItem[]>();

export const getVoiceChips = (key: string) => byKey.get(key) ?? EMPTY;

export function setVoiceChips(key: string, list: VoiceChipItem[]) {
   if (list.length) byKey.set(key, list);
   else byKey.delete(key);
}
