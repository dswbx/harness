import type { AgentUpdate, AgentUpdateState, AgentUpdates } from "@harness/api";
import { describe, expect, it } from "vitest";
import {
   checkedLine,
   countedUpdates,
   freshUpdates,
   prefsOf,
   toasts,
   updateNames,
   waitingUpdates,
} from "./updates";

const upd = (
   id: string,
   state: AgentUpdateState = { type: "available" },
   more: Partial<AgentUpdate> = {},
): AgentUpdate => ({
   agent_id: id,
   name: id,
   icon: null,
   website: null,
   current: "1.0.0",
   latest: "1.1.0",
   patch: false,
   held: false,
   skipped: false,
   later: false,
   state,
   ...more,
});

const all = (updates: AgentUpdate[], more: Partial<AgentUpdates> = {}): AgentUpdates => ({
   prefs: {},
   checked_ms: null,
   checking: false,
   error: null,
   updates,
   skipped: {},
   ...more,
});

const ids = (l: AgentUpdate[]) => l.map((x) => x.agent_id);

describe("Agent update counts", () => {
   const u = all([
      upd("a"),
      upd("held", undefined, { held: true }),
      upd("skipped", undefined, { skipped: true }),
      upd("later", undefined, { later: true }),
      upd("done", { type: "updated" }),
      upd("busy", { type: "waiting", sessions: 2 }),
      upd("queued", { type: "waiting", sessions: 0 }),
      upd("down", { type: "downloading", percent: null }),
      upd("failed", { type: "failed", error: "x" }),
   ]);

   it("count: not held, not skipped, not just updated", () => {
      expect(ids(countedUpdates(u))).toEqual(["a", "later", "busy", "queued", "down", "failed"]);
   });

   it("fresh: counted, available and not Later", () => {
      expect(ids(freshUpdates(u))).toEqual(["a"]);
   });

   it("waiting: only those held back by working Sessions, not the queued ones", () => {
      expect(ids(waitingUpdates(u))).toEqual(["busy"]);
   });

   it("no snapshot yet counts nothing", () => {
      expect(countedUpdates(null)).toEqual([]);
      expect(freshUpdates(null)).toEqual([]);
   });
});

describe("Agent update prefs and text", () => {
   it("fills in the core's defaults", () => {
      expect(prefsOf({})).toEqual({
         check_every: "every_6h",
         notify: "badge_toast",
         auto_install: "off",
      });
      expect(prefsOf({ notify: "system" }).notify).toBe("system");
   });

   it("toasts only for badge_toast and system", () => {
      expect([toasts("badge"), toasts("badge_toast"), toasts("system"), toasts(null)]).toEqual([
         false,
         true,
         true,
         false,
      ]);
   });

   it("says when the registry was last checked", () => {
      const now = 1_000_000_000;
      expect(checkedLine(null, now)).toBe("Not checked yet");
      expect(checkedLine(all([], { checked_ms: now - 12 * 60_000 }), now)).toBe(
         "Last checked 12m ago",
      );
      expect(checkedLine(all([], { checked_ms: now, checking: true }), now)).toBe("Checking…");
   });

   it("names the updates for the toast", () => {
      expect(updateNames([upd("Claude"), upd("Codex", undefined, { latest: "0.10.0" })])).toBe(
         "Claude 1.1.0 · Codex 0.10.0",
      );
   });
});
