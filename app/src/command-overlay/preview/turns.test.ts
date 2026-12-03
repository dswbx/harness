import type { Event, EventKind } from "@harness/api";
import { describe, expect, it } from "vitest";
import { turnsAround } from "./turns";

let seq = 0;
const ev = (kind: EventKind, thread: string | null = "main"): Event => ({
   v: 1,
   seq: seq++,
   session_id: "s1",
   thread_id: thread,
   ts_ms: 0,
   kind,
});
const turn = (n: number, thread = "main"): Event[] => [
   ev(
      { type: "TurnStarted", turn_id: `t${n}`, text: `ask ${n}`, attachments: [], context: null },
      thread,
   ),
   ev({ type: "AgentMessageChunk", text: `reply ${n} ` }, thread),
   ev({ type: "AgentMessageChunk", text: "more" }, thread),
   ev({ type: "TurnEnded", turn_id: `t${n}`, stop_reason: "end_turn" }, thread),
];

describe("turnsAround", () => {
   it("2 Turns before and after the hit's Turn, agent chunks joined, other Threads left out", () => {
      seq = 0;
      const log = [1, 2, 3, 4, 5, 6, 7].flatMap((n) => [...turn(n), ...turn(n, "side-1")]);
      // Turn 4 of the main Thread: its agent message is keyed by its first chunk.
      const hitSeq = log.find(
         (e) => e.thread_id === "main" && e.kind.type === "TurnStarted" && e.kind.text === "ask 4",
      )!.seq;
      const got = turnsAround(log, "main", hitSeq + 1);
      expect(got.map((t) => t.messages.map((m) => m.text))).toEqual([
         ["ask 2", "reply 2 more"],
         ["ask 3", "reply 3 more"],
         ["ask 4", "reply 4 more"],
         ["ask 5", "reply 5 more"],
         ["ask 6", "reply 6 more"],
      ]);
      expect(got[2]!.messages[1]!.seq).toBe(hitSeq + 1);
   });

   it("a seq before every Turn: nothing", () => {
      seq = 10;
      expect(turnsAround(turn(1), "main", 3)).toEqual([]);
   });
});
