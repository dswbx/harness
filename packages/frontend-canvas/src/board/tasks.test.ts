import type { TaskSummary } from "@harness/api";
import { describe, expect, it } from "vitest";
import { externalSession } from "./tasks";

const t = (o: Partial<TaskSummary>) =>
   ({ origin_session_id: null, origin_title: null, sessions: [], ...o }) as TaskSummary;

describe("externalSession", () => {
   it("null for a task of this Session (origin or linked)", () => {
      expect(externalSession({ sessionId: "s1" }, t({ origin_session_id: "s1" }))).toBeNull();
      const linked = t({
         origin_session_id: "s2",
         sessions: [{ session_id: "s1", started_ms: 1 }] as never,
      });
      expect(externalSession({ sessionId: "s1" }, linked)).toBeNull();
   });
   it("the origin title otherwise: live, cached, or deleted", () => {
      const task = t({ origin_session_id: "s2", origin_title: "Old" });
      expect(externalSession({ sessionId: "s1" }, task)).toEqual({ title: "Old" });
      const sessions = [{ id: "s2", title: "Live" }];
      expect(externalSession({ sessionId: "s1", sessions }, task)).toEqual({ title: "Live" });
      expect(externalSession({ sessionId: "s1", sessions: [] }, task)).toEqual({
         title: "Old (deleted)",
      });
      expect(externalSession({ sessionId: "s1" }, t({}))).toEqual({ title: null });
   });
   it("never external without a board Session", () => {
      expect(externalSession({}, t({ origin_session_id: "s2" }))).toBeNull();
   });
});
