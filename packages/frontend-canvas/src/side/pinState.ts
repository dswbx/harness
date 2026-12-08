import type { ThreadInfo } from "@harness/api";
import { type ThreadState, waitsForUser } from "@harness/frontend-kit/state";

// What a pin shows of its side chat: state, title and unread replies.

/** Below this zoom a pin shows only its dot. */
export const DOT_ZOOM = 0.3;

export type PinStatus = "working" | "waiting" | "resolved" | "idle";

/** The side chat's state for its pin. `thread`: the Thread's state, null before its first Event. */
export function pinStatus(thread: ThreadState | null, info: ThreadInfo | undefined): PinStatus {
   if (info?.resolved) return "resolved";
   if (!thread) return "idle";
   if (waitsForUser(thread)) return "waiting";
   return thread.turnId !== null ? "working" : "idle";
}

/** The Thread's own replies (not its subagents'): what the unread count counts. */
export const replyCount = (thread: ThreadState | null) =>
   thread ? thread.items.filter((i) => i.type === "agent" && i.parent === null).length : 0;

/** The Thread's last own reply, for "Send summary to Main"; null before the first one. */
export function lastReply(thread: ThreadState | null): string | null {
   const items = thread?.items ?? [];
   for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]!;
      if (it.type === "agent" && it.parent === null && it.text.trim()) return it.text;
   }
   return null;
}

/** A pin's screen size in px: smaller when zoomed out, never below a readable size. */
export const pinSize = (zoom: number) => Math.round(24 * Math.min(1, Math.max(0.75, zoom)));

/** Space between pins stacked at one spot, screen px. */
export const STACK_GAP = 4;

/**
 * Each pin's place in the stack at its spot: pins with the same `key` (layer and tip, e.g. on one
 * subcanvas card) form a list, top down, in document order. Hidden pins (`shown` false) take no
 * place. So their titles do not cover each other.
 */
export function stackRanks(keys: readonly string[], shown: readonly boolean[]): number[] {
   const count = new Map<string, number>();
   return keys.map((k, i) => {
      if (!shown[i]) return 0;
      const n = count.get(k) ?? 0;
      count.set(k, n + 1);
      return n;
   });
}
