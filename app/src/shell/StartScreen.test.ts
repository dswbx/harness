import type { SessionSummary } from "@harness/api";
import { describe, expect, it } from "vitest";
import { isFirstRun, startLists } from "./StartScreen";

const s = (id: string, updated: number, extra: Partial<SessionSummary> = {}) =>
   ({
      id,
      updated_ms: updated,
      status: "idle",
      archived: false,
      unused: false,
      ...extra,
   }) as SessionSummary;

describe("startLists", () => {
   it("puts waiting Sessions first and the newest others in Recent, at most 3 each", () => {
      const r = startLists([
         s("a", 1),
         s("b", 5, { status: "needs_attention" }),
         s("c", 4),
         s("d", 3, { status: "working" }),
         s("e", 2),
      ]);
      expect(r.needs.map((x) => x.id)).toEqual(["b"]);
      expect(r.recent.map((x) => x.id)).toEqual(["c", "d", "e"]);
   });
   it("leaves out archived Sessions and unused Quick drafts", () => {
      const r = startLists([s("a", 1, { archived: true }), s("b", 2, { unused: true }), s("c", 3)]);
      expect(r.recent.map((x) => x.id)).toEqual(["c"]);
   });
});

describe("isFirstRun", () => {
   it("is true with no Sessions or only unused Quick drafts, false once one is used (archived too)", () => {
      expect(isFirstRun([])).toBe(true);
      expect(isFirstRun([s("a", 1, { unused: true })])).toBe(true);
      expect(isFirstRun([s("a", 1, { archived: true })])).toBe(false);
   });
});
