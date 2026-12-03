import type { Event } from "@harness/api";

/** One message in a preview: a user prompt or a run of agent text, keyed by its first `seq`. */
export type PreviewMessage = { seq: number; role: "user" | "agent"; text: string };
export type PreviewTurn = { seq: number; messages: PreviewMessage[] };

/**
 * The Turns of `threadId` around the one that holds `seq`: `n` before and `n` after (ADR 0036 message
 * preview). Agent text is a Thread's own `AgentMessageChunk` run (subagent text is left out); a tool call,
 * thought or other Event ends the run, like the core's index does. The message keyed by `seq` is the hit.
 */
export function turnsAround(
   events: readonly Event[],
   threadId: string | null,
   seq: number,
   n = 2,
): PreviewTurn[] {
   const turns: PreviewTurn[] = [];
   let run: PreviewMessage | null = null;
   const current = (at: number) => {
      let t = turns.at(-1);
      if (!t) turns.push((t = { seq: at, messages: [] }));
      return t;
   };
   for (const e of events) {
      if ((e.thread_id ?? null) !== (threadId ?? null)) continue;
      const k = e.kind;
      if (k.type === "TurnStarted") {
         run = null;
         turns.push({ seq: e.seq, messages: [{ seq: e.seq, role: "user", text: k.text }] });
      } else if (k.type === "AgentMessageChunk" && !k.parent_tool_call_id) {
         if (run) run.text += k.text;
         else {
            run = { seq: e.seq, role: "agent", text: k.text };
            current(e.seq).messages.push(run);
         }
      } else if (k.type !== "AgentMessageChunk") run = null;
   }
   let at = -1;
   for (let i = 0; i < turns.length; i++) if (turns[i]!.seq <= seq) at = i;
   if (at < 0) return [];
   return turns.slice(Math.max(0, at - n), at + n + 1);
}
