import { describe, expect, it } from "vitest";
import { collectHotwords, recordActions, registerActionSource, registerHotwords } from "./actions";

describe("voice action registry", () => {
   it("is empty with no sources", () => {
      expect(collectHotwords("canvas")).toEqual({ hotwords: [], labels: [] });
      expect(recordActions("canvas", (p) => p).stop()).toEqual([]);
   });

   it("collects hotwords and labels per surface without repeats; unregister removes them", () => {
      const off1 = registerHotwords("canvas", () => ({
         hotwords: ["Login", " Notes "],
         labels: [{ id: "r1", label: "Login" }],
      }));
      const off2 = registerHotwords("canvas", () => ({
         hotwords: ["Login"],
         labels: [{ id: "r1", label: "Login" }],
      }));
      registerHotwords("chat", () => ({ hotwords: ["Other"] }))();
      expect(collectHotwords("canvas")).toEqual({
         hotwords: ["Login", "Notes"],
         labels: [{ id: "r1", label: "Login" }],
      });
      expect(collectHotwords("chat").hotwords).toEqual([]);
      off1();
      off2();
      expect(collectHotwords("canvas").hotwords).toEqual([]);
   });

   it("records actions in audio ms, sorted, and stops the sources", () => {
      let stopped = 0;
      let emit: Parameters<Parameters<typeof registerActionSource>[1]>[0] = () => {};
      const off = registerActionSource("chat", (e) => {
         emit = e;
         return () => stopped++;
      });
      const rec = recordActions("chat", (perf) => perf - 1000);
      emit({ kind: "el.select", at: 1900, target: { id: "m1", label: "Hello" } });
      emit({ kind: "text.select", at: 1400, end: 1600 });
      const actions = rec.stop();
      expect(stopped).toBe(1);
      expect(actions).toEqual([
         { kind: "text.select", t_ms: 400, end_ms: 600, perf_ms: 1400 },
         { kind: "el.select", t_ms: 900, perf_ms: 1900, target: { id: "m1", label: "Hello" } },
      ]);
      off();
   });
});
