import type { Event, EventKind } from "@harness/api";
import { describe, expect, it } from "vitest";
import { createReducer, initialState } from "./reducer";
import { threadState } from "./threads";

const { reduceBatch } = createReducer({ decodeTool: () => null });
let seq = 0;
const ev = (thread_id: string | null, kind: EventKind): Event =>
   ({ seq: ++seq, ts_ms: seq, thread_id, kind }) as Event;
const started = (id: string, main: boolean) => ev(id, { type: "ThreadStarted", main } as EventKind);
const chunk = (id: string, text: string) =>
   ev(id, { type: "AgentMessageChunk", message_id: `m-${id}`, text } as EventKind);

describe("threadState", () => {
   const state = reduceBatch(initialState(), [
      started("main", true),
      chunk("main", "hello"),
      started("side", false),
      chunk("side", "aside"),
   ]);

   it("selects the Main Thread as the top level, by id or null", () => {
      expect(threadState(state, null)).toBe(state);
      expect(threadState(state, "main")).toBe(state);
      expect(state.items.map((i) => i.type)).toEqual(["agent"]);
   });

   it("selects a Side Thread's own Items", () => {
      const side = threadState(state, "side");
      expect(side?.side).toBe(true);
      expect(side?.items.map((i) => (i.type === "agent" ? i.text : i.type))).toEqual(["aside"]);
   });

   it("is null for a Side Thread without Events, and the top level before the Main Thread is known", () => {
      expect(threadState(state, "other")).toBeNull();
      const early = initialState();
      expect(threadState(early, "side")).toBe(early);
   });
});
