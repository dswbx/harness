import type { Event } from "@harness/api";
import { type Ctx, sideCtx } from "./draft";
import type { ThreadState } from "./types";

/*
 * The Thread layout of the state: the first main `ThreadStarted` names the Main Thread. Its Items,
 * and Session-level Events, fold into the top level; each Side Thread's fold into `threads[id]`.
 * A View that shows one Thread (a side chat, a canvas pin) selects it with `threadState`.
 */

/** The first main `ThreadStarted` names the Main Thread. */
export function adoptMainThread(c: Ctx, e: Event) {
   const d = c.d;
   if (e.kind.type === "ThreadStarted" && e.kind.main && !d.mainThreadId)
      d.mainThreadId = e.thread_id;
}

/** Where an Event folds: a Side Thread's own context, else the top level (Main Thread, Session-level). */
export function threadCtx(c: Ctx, e: Event): Ctx {
   const d = c.d;
   return e.thread_id && d.mainThreadId && e.thread_id !== d.mainThreadId
      ? sideCtx(c, e.thread_id)
      : c;
}

/**
 * One Thread's state, as `threadCtx` folded it: the top level for the Main Thread (`null`: the Main
 * Thread), and for every Thread while the Main Thread is not known yet; else the Side Thread's
 * own state, null before its first Event.
 */
export function threadState(state: ThreadState, threadId: string | null): ThreadState | null {
   if (threadId === null || !state.mainThreadId || threadId === state.mainThreadId) return state;
   return state.threads[threadId] ?? null;
}
