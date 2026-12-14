import { describe, expect, it, vi } from "vitest";
import {
   ActionLog,
   collectHotwords,
   MAX_LABEL,
   recordAction,
   recordActions,
   recordingActions,
   registerActionSource,
   registerHotwords,
} from "./actions";

const log = (max?: number) => new ActionLog((perf) => perf - 1000, max);
const msg = { id: "m1", label: "Hello there", type: "message" };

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
         hotwords: ["login"],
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

   it("keeps made-up names out of hotwords, but keeps them as labels", () => {
      const names = [
         "html-mxa1b2c3d4e5.html",
         "shot_2026-01-02_at_10.20.30Z_2x.png",
         "rec_0123abcd4567",
      ];
      const kept = ["Login", "API-42 notes", "OAuth2", "v2 plan", "README.md"];
      const off = registerHotwords("canvas", () => ({
         labels: [...names, ...kept].map((label, i) => ({ id: `e${i}`, label })),
      }));
      const r = collectHotwords("canvas");
      expect(r.hotwords).toEqual(kept);
      expect(r.labels.map((l) => l.label)).toEqual([...names, ...kept]);
      off();
   });

   it("caps hotwords (100, 50 per source) and keeps long labels out of them", () => {
      const long = "a very long task title that is a whole sentence about the login form";
      const many = (p: string) =>
         Array.from({ length: 80 }, (_, i) => ({ id: `${p}${i}`, label: `${p} ${i}` }));
      const offs = [
         registerHotwords("chat", () => ({ labels: [{ id: "t", label: long }, ...many("Task")] })),
         registerHotwords("chat", () => ({ labels: many("File") })),
         registerHotwords("chat", () => ({ labels: [{ id: "p", label: "Changes" }] })),
      ];
      const r = collectHotwords("chat");
      // 49 + 50 + 1: the long title is a label only.
      expect(r.hotwords).toHaveLength(100);
      expect(r.hotwords).toContain("Changes");
      expect(r.hotwords).not.toContain(long);
      expect(r.labels).toHaveLength(100);
      expect(r.labels[0]).toEqual({ id: "t", label: long });
      expect(r.hotwords).toContain("File 49");
      expect(r.hotwords).not.toContain("Task 49");
      for (const off of offs) off();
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

   it("listens only while a recording on its surface runs", () => {
      const source = vi.fn(() => () => {});
      const off = registerActionSource("canvas", source);
      expect(source).not.toHaveBeenCalled();
      expect(recordingActions("canvas")).toBe(false);
      recordAction("canvas", { kind: "el.select", at: 5 }); // no recording: dropped
      const chat = recordActions("chat", (p) => p);
      recordAction("canvas", { kind: "el.select", at: 6 }); // another surface: dropped
      expect(source).not.toHaveBeenCalled();
      expect(chat.stop()).toEqual([]);
      const rec = recordActions("canvas", (p) => p);
      expect(source).toHaveBeenCalledTimes(1);
      recordAction("canvas", { kind: "el.select", at: 7 });
      expect(rec.stop()).toEqual([{ kind: "el.select", t_ms: 7, perf_ms: 7 }]);
      expect(recordingActions("canvas")).toBe(false);
      off();
   });

   it("starts a source registered while a recording runs, and stops it when it goes", () => {
      const rec = recordActions("chat", (p) => p);
      let stopped = 0;
      const off = registerActionSource("chat", (emit) => {
         emit({ kind: "panel.open", at: 3, target: { id: "files", label: "Files" } });
         return () => stopped++;
      });
      off();
      expect(stopped).toBe(1);
      expect(rec.stop()).toHaveLength(1);
      expect(stopped).toBe(1);
   });
});

describe("ActionLog", () => {
   it("merges a click and a text selection in the same message (earlier time wins)", () => {
      const l = log();
      l.push({ kind: "message.select", at: 2000, target: msg });
      l.push({
         kind: "message.select",
         at: 1800,
         end: 2300,
         target: msg,
         detail: { text: "there" },
      });
      expect(l.list()).toEqual([
         {
            kind: "message.select",
            t_ms: 800,
            end_ms: 1300,
            perf_ms: 1800,
            target: msg,
            detail: { text: "there" },
         },
      ]);
   });

   it("keeps a selection apart from a click long before it or on another message", () => {
      const l = log();
      l.push({ kind: "message.select", at: 2000, target: msg });
      l.push({ kind: "message.select", at: 4000, target: msg, detail: { text: "there" } });
      l.push({ kind: "message.select", at: 4100, target: { ...msg, id: "m2" } });
      expect(l.list()).toHaveLength(3);
   });

   it("drops a repeat of the last action within 1.5 s", () => {
      const l = log();
      const row = { id: "t1", label: "Fix login", type: "task" };
      l.push({ kind: "row.select", at: 1000, target: row });
      l.push({ kind: "row.select", at: 1500, target: row });
      l.push({ kind: "row.select", at: 4000, target: row });
      expect(l.list().map((a) => a.t_ms)).toEqual([0, 3000]);
   });

   it("collapses drag moves into one move with the first from and the last to", () => {
      const l = log();
      const a = { id: "r1", label: "Login", type: "rect" };
      const b = { id: "r2", label: "Notes", type: "rect" };
      // Two elements dragged apart in turns, frame by frame.
      for (let i = 0; i < 5; i++) {
         const at = 2000 + i * 16;
         l.push({
            kind: "el.move",
            at,
            target: a,
            detail: { fromX: i * 10, fromY: 0, toX: (i + 1) * 10, toY: 0 },
         });
         l.push({
            kind: "el.move",
            at,
            target: b,
            detail: { fromX: 0, fromY: i, toX: 0, toY: i + 1 },
         });
      }
      const out = l.list();
      expect(out).toHaveLength(2);
      expect(out[0]).toMatchObject({
         t_ms: 1000,
         end_ms: 1064,
         target: a,
         detail: { fromX: 0, fromY: 0, toX: 50, toY: 0 },
      });
      expect(out[1]!.detail).toEqual({ fromX: 0, fromY: 0, toX: 0, toY: 5 });
   });

   it("starts a new move after a pause, or after another action on the same target", () => {
      const l = log();
      const a = { id: "r1", label: "Login", type: "rect" };
      const move = (at: number) =>
         l.push({ kind: "el.move", at, target: a, detail: { fromX: 0, toX: 1 } });
      move(1000);
      move(3000);
      l.push({ kind: "el.color", at: 3100, target: a, detail: { from: "blue", to: "red" } });
      move(3200);
      expect(l.list().map((x) => x.kind)).toEqual(["el.move", "el.move", "el.color", "el.move"]);
   });

   it("joins actions of one gesture at any gap, and only those", () => {
      const l = log();
      const a = { id: "t1", label: "Hi", type: "text" };
      l.push({
         kind: "el.edit",
         at: 1000,
         target: a,
         gesture: "g1",
         detail: { before: "", after: "H" },
      });
      l.push({
         kind: "el.edit",
         at: 5000,
         target: a,
         gesture: "g1",
         detail: { before: "H", after: "Hi" },
      });
      l.push({
         kind: "el.edit",
         at: 5100,
         target: a,
         gesture: "g2",
         detail: { before: "Hi", after: "Hi!" },
      });
      expect(l.list().map((x) => x.detail)).toEqual([
         { before: "", after: "Hi" },
         { before: "Hi", after: "Hi!" },
      ]);
   });

   it("drops a hover of the target the last action was on", () => {
      const l = log();
      const a = { id: "r1", label: "Login", type: "rect" };
      l.push({ kind: "el.select", at: 1000, target: a });
      l.push({ kind: "el.hover", at: 1200, target: a, detail: { dwellMs: 600 } });
      l.push({ kind: "el.hover", at: 1300, target: { ...a, id: "r2" }, detail: { dwellMs: 600 } });
      l.push({ kind: "el.hover", at: 1400, target: { ...a, id: "r2" }, detail: { dwellMs: 600 } });
      expect(l.list().map((x) => `${x.kind} ${x.target?.id}`)).toEqual([
         "el.select r1",
         "el.hover r2",
      ]);
   });

   it("caps the count and says how many more there were", () => {
      const l = log(3);
      for (let i = 0; i < 5; i++)
         l.push({ kind: "row.select", at: 1000 + i * 2000, target: { id: `t${i}` } });
      const out = l.list();
      expect(out).toHaveLength(4);
      expect(out[3]).toEqual({
         kind: "actions.dropped",
         t_ms: 4000,
         text: "2 more UI actions were not recorded",
      });
   });

   it("cuts labels and selected text short and keeps the detail flat", () => {
      const l = log();
      l.push({
         kind: "message.select",
         at: 1000,
         target: { id: "m1", label: `${"word ".repeat(40)}`, type: "message" },
         detail: { text: "x".repeat(500), nested: { body: "secret" } },
      });
      const [a] = l.list();
      expect(a!.target!.label!.length).toBeLessThanOrEqual(MAX_LABEL);
      expect(a!.detail).toEqual({ text: `${"x".repeat(MAX_LABEL - 1)}…` });
   });
});
