import type { ThreadInfo } from "@harness/api";
import { initialState, type ThreadState } from "@harness/frontend-kit/state";
import { describe, expect, it } from "vitest";
import { lastReply, pinSize, pinStatus, replyCount, stackRanks } from "./pinState";

const info = (resolved: boolean): ThreadInfo => ({
   id: "side-1",
   main: false,
   title: "Tent?",
   agentTitle: null,
   forkedFrom: null,
   anchor: null,
   resolved,
   turns: 1,
   lastAt: 1,
});
const agent = (id: string, text: string, parent: string | null = null) =>
   ({ type: "agent", id, text, ts: 1, parent }) as const;
const thread = (patch: Partial<ThreadState>): ThreadState => ({ ...initialState(), ...patch });

describe("pin state", () => {
   it("resolved wins; else working while a Turn runs; idle before the Thread exists", () => {
      expect(pinStatus(thread({ turnId: "t1" }), info(true))).toBe("resolved");
      expect(pinStatus(thread({ turnId: "t1" }), info(false))).toBe("working");
      expect(pinStatus(thread({}), info(false))).toBe("idle");
      expect(pinStatus(null, undefined)).toBe("idle");
   });

   it("counts and picks the Thread's own replies, not a subagent's", () => {
      const t = thread({
         items: [agent("a1", "First"), agent("a2", "From a subagent", "call-1"), agent("a3", " ")],
      });
      expect(replyCount(t)).toBe(2);
      expect(lastReply(t)).toBe("First");
      expect(lastReply(null)).toBeNull();
   });

   it("a pin shrinks with zoom down to a readable size", () => {
      expect(pinSize(2)).toBe(24);
      expect(pinSize(0.8)).toBe(19);
      expect(pinSize(0.3)).toBe(18);
   });
});

describe("stackRanks", () => {
   it("lists pins at one spot top down; other spots and hidden pins do not count", () => {
      expect(stackRanks(["a", "b", "a", "a", "b"], [true, true, false, true, true])).toEqual([
         0, 0, 0, 1, 1,
      ]);
   });
});
