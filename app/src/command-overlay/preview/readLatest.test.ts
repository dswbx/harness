import type { Event, EventKind, HarnessClient, LogPage } from "@harness/api";
import { describe, expect, it } from "vitest";
import { readLatest } from "./MessagePreview";
import { turnsAround } from "./turns";

const ev = (seq: number, kind: EventKind, thread = "main"): Event => ({
   v: 1,
   seq,
   session_id: "s1",
   thread_id: thread,
   ts_ms: 0,
   kind,
});

/** A client whose log pages are cut from `log` like the core does. */
function clientOf(log: Event[]): HarnessClient {
   const readLogPage = async (from: number, to?: number | null): Promise<LogPage> => {
      const end = to ?? log.length;
      return { events: log.filter((e) => e.seq >= from && e.seq < end), end, more: false };
   };
   return { sessionApi: () => ({ readLogPage }) } as unknown as HarnessClient;
}

describe("readLatest", () => {
   it("finds the Main Thread and gives its last Turns, not a Side Thread's", async () => {
      const log: Event[] = [
         ev(0, { type: "ThreadStarted", agent_id: "a", main: true } as EventKind),
      ];
      for (let n = 0; n < 5; n++) {
         log.push(
            ev(log.length, {
               type: "TurnStarted",
               turn_id: `t${n}`,
               text: `ask ${n}`,
               attachments: [],
               context: null,
            }),
         );
         log.push(ev(log.length, { type: "AgentMessageChunk", text: `reply ${n}` }));
      }
      log.push(
         ev(
            log.length,
            {
               type: "TurnStarted",
               turn_id: "side",
               text: "side ask",
               attachments: [],
               context: null,
            },
            "side",
         ),
      );
      const { events, mainThread } = await readLatest(clientOf(log), "s1");
      expect(mainThread).toBe("main");
      const turns = turnsAround(events, mainThread, Number.MAX_SAFE_INTEGER);
      expect(turns.map((t) => t.messages[0]!.text)).toEqual(["ask 2", "ask 3", "ask 4"]);
   });
   it("an empty log gives no Events", async () => {
      expect((await readLatest(clientOf([]), "s1")).events).toEqual([]);
   });
});
