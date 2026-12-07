import type { TaskDep } from "@harness/api";
import { describe, expect, it } from "vitest";
import { applyOps, type Op } from "./ops";
import { emptyDoc } from "./parse";
import type { CanvasDoc, CanvasElement } from "./schema";
import { changedDeps, type TaskEffect, UndoHistory } from "./undo";

const rect = (id: string): CanvasElement => ({
   id,
   type: "rect",
   x: 0,
   y: 0,
   w: 10,
   h: 10,
   style: {},
   createdAt: 1,
   createdBy: "user",
   label: id,
});

/** Applies `ops` and records them, as the store does. */
function apply(h: UndoHistory, doc: CanvasDoc, ops: Op[], key?: string) {
   const r = applyOps(doc, ops);
   h.record(r.inverse, key);
   return r.doc;
}

const xOf = (doc: CanvasDoc, id: string) => doc.elements.find((e) => e.id === id)?.x;

describe("UndoHistory", () => {
   it("keeps the steps of one drag as one move back", () => {
      const h = new UndoHistory();
      let d = apply(h, emptyDoc(), [{ op: "create", element: rect("a") }]);
      for (let i = 0; i < 50; i++)
         d = apply(h, d, [{ op: "move", ids: ["a"], dx: 3, dy: 1 }], "drag");
      d = apply(h, d, [{ op: "update", id: "a", patch: { label: "moved" } }], "drag");
      d = apply(h, d, [{ op: "move", ids: ["a"], dx: 2, dy: 0 }], "drag");
      const u = h.undo(d)!;
      expect(u.doc.elements[0]).toMatchObject({ x: 0, y: 0, label: "a" });
      expect(h.undo(u.doc)!.doc.elements).toEqual([]);
   });

   it("undoes and redoes step by step", () => {
      const h = new UndoHistory();
      const d0 = emptyDoc();
      const d1 = apply(h, d0, [{ op: "create", element: rect("a") }]);
      const d2 = apply(h, d1, [{ op: "move", ids: ["a"], dx: 5, dy: 0 }]);
      expect([h.canUndo, h.canRedo]).toEqual([true, false]);

      const u1 = h.undo(d2)!;
      expect(u1.doc).toEqual(d1);
      const u0 = h.undo(u1.doc)!;
      expect(u0.doc).toEqual(d0);
      expect(h.undo(u0.doc)).toBeNull();
      expect([h.canUndo, h.canRedo]).toEqual([false, true]);

      const r1 = h.redo(u0.doc)!;
      expect(r1.doc).toEqual(d1);
      expect(h.redo(r1.doc)!.doc).toEqual(d2);
      expect(h.redo(d2)).toBeNull();
   });

   it("merges steps with the same key into one (a gesture, a Turn)", () => {
      const h = new UndoHistory();
      let doc = apply(h, emptyDoc(), [{ op: "create", element: rect("a") }]);
      const before = doc;
      for (let i = 0; i < 5; i++)
         doc = apply(h, doc, [{ op: "move", ids: ["a"], dx: 2, dy: 0 }], "drag-1");
      doc = apply(h, doc, [{ op: "move", ids: ["a"], dx: 100, dy: 0 }], "drag-2");
      expect(xOf(doc, "a")).toBe(110);

      doc = h.undo(doc)!.doc;
      expect(xOf(doc, "a")).toBe(10);
      doc = h.undo(doc)!.doc;
      expect(doc).toEqual(before);
      doc = h.redo(doc)!.doc;
      expect(xOf(doc, "a")).toBe(10);
   });

   it("a new change drops the redo steps", () => {
      const h = new UndoHistory();
      let doc = apply(h, emptyDoc(), [{ op: "create", element: rect("a") }]);
      doc = h.undo(doc)!.doc;
      apply(h, doc, [{ op: "create", element: rect("b") }]);
      expect(h.canRedo).toBe(false);
   });

   it("skips ops whose element is gone (changed elsewhere)", () => {
      const h = new UndoHistory();
      let doc = apply(h, emptyDoc(), [
         { op: "create", element: rect("a") },
         { op: "create", element: rect("b") },
      ]);
      doc = applyOps(doc, [{ op: "delete", ids: ["a"] }]).doc;
      const u = h.undo(doc)!;
      expect(u.doc).toEqual(emptyDoc());
   });

   it("drops the last step only when it has the key", () => {
      const h = new UndoHistory();
      const doc = apply(h, emptyDoc(), [{ op: "create", element: rect("a") }], "one");
      apply(h, doc, [{ op: "create", element: rect("b") }], "two");
      expect(h.drop("one")).toBe(false);
      expect(h.drop("two")).toBe(true);
      expect(h.drop("two")).toBe(false);
      expect(h.canUndo).toBe(true);
   });
   it("undoes every step of a key, also under later steps", () => {
      const h = new UndoHistory();
      let doc = apply(h, emptyDoc(), [{ op: "create", element: rect("a") }], "agent");
      doc = apply(h, doc, [{ op: "create", element: rect("u") }], "user");
      doc = apply(h, doc, [{ op: "move", ids: ["a"], dx: 7, dy: 0 }], "agent");
      const r = h.undoKey(doc, "agent")!;
      expect(r.doc.elements.map((e) => e.id)).toEqual(["u"]);
      expect(h.undoKey(r.doc, "agent")).toBeNull();
      // The user's step is still there.
      expect(h.undo(r.doc)!.doc).toEqual(emptyDoc());
   });
   it("keeps a step's key through undo and redo (a receipt's Undo still finds it)", () => {
      const h = new UndoHistory();
      const d1 = apply(h, emptyDoc(), [{ op: "create", element: rect("a") }], "agent:t:1");
      const d2 = h.redo(h.undo(d1)!.doc)!.doc;
      expect(d2).toEqual(d1);
      const r = h.undoKey(d2, "agent:t:1");
      expect(r?.doc).toEqual(emptyDoc());
      // Undone by key at the top: it can be redone, still with its key.
      const d3 = h.redo(r!.doc)!.doc;
      expect(h.undoKey(d3, "agent:t:1")?.doc).toEqual(emptyDoc());
   });

   it("undoes task effects with their `before` and redoes them with their `after`", () => {
      const h = new UndoHistory();
      const add: TaskEffect = { taskId: "t3", dep: "t2", before: null, after: "follow_up" };
      h.record([], undefined, [add]);
      expect(h.canUndo).toBe(true);
      const u = h.undo(emptyDoc())!;
      expect(u.ops).toEqual([]);
      expect(u).toMatchObject({ effects: [add], to: "before" });
      const r = h.redo(u.doc)!;
      expect(r).toMatchObject({ effects: [add], to: "after" });
   });

   it("merges effects by key as a sequence: undo runs them newest first, redo oldest first", () => {
      const h = new UndoHistory();
      const doc = apply(h, emptyDoc(), [{ op: "create", element: rect("a") }], "g");
      const e1: TaskEffect = { taskId: "t3", dep: "t1", before: null, after: "blocks" };
      const e2: TaskEffect = { taskId: "t3", dep: "t1", before: "blocks", after: "follow_up" };
      const e3: TaskEffect = { taskId: "t4", dep: "t1", before: null, after: "blocks" };
      h.record([], "g", [e1]);
      h.record([], "g", [e2, e3]);
      const u = h.undo(doc)!;
      // One step: the card goes and the dep changes are undone, newest first.
      expect(u.doc).toEqual(emptyDoc());
      expect(u.effects).toEqual([e3, e2, e1]);
      expect(h.canUndo).toBe(false);
      expect(h.redo(u.doc)!.effects).toEqual([e1, e2, e3]);
   });

   it("forgets a step whose effects the task store refused", () => {
      const h = new UndoHistory();
      h.record([], undefined, [{ taskId: "t3", dep: "t1", before: null, after: "blocks" }]);
      const u = h.undo(emptyDoc())!;
      expect(h.canRedo).toBe(true);
      expect(h.forget(u.step!)).toBe(true);
      expect([h.canUndo, h.canRedo]).toEqual([false, false]);
   });

   it("forgetEffects takes effects out of their step, and drops a step left empty", () => {
      const h = new UndoHistory();
      const doc = apply(h, emptyDoc(), [{ op: "create", element: rect("a") }], "g");
      const e1: TaskEffect = { taskId: "t3", dep: "t1", before: null, after: "blocks" };
      h.record([], "g", [e1]);
      expect(h.forgetEffects([e1])).toBe(true);
      // The card stays in the step.
      expect(h.undo(doc)).toMatchObject({ doc: emptyDoc(), effects: [] });
      const e2: TaskEffect = { taskId: "t3", dep: "t1", before: null, after: "blocks" };
      h.record([], undefined, [e2]);
      expect(h.forgetEffects([e2])).toBe(true);
      expect(h.canUndo).toBe(false);
   });
});

describe("changedDeps", () => {
   it("applies changes in order on the deps given; null when the result is no change", () => {
      const cur: TaskDep[] = [
         { id: "t1", kind: "blocks" },
         { id: "t2", kind: "follow_up" },
      ];
      expect(changedDeps(cur, [{ dep: "t3", kind: "blocks" }])).toEqual([
         ...cur,
         { id: "t3", kind: "blocks" },
      ]);
      expect(changedDeps(cur, [{ dep: "t1", kind: "follow_up" }])).toEqual([
         { id: "t1", kind: "follow_up" },
         { id: "t2", kind: "follow_up" },
      ]);
      expect(changedDeps(cur, [{ dep: "t2", kind: null }])).toEqual([{ id: "t1", kind: "blocks" }]);
      // Gone already, or there already: no change.
      expect(changedDeps(cur, [{ dep: "t9", kind: null }])).toBeNull();
      expect(changedDeps(cur, [{ dep: "t1", kind: "blocks" }])).toBeNull();
      expect(
         changedDeps(cur, [
            { dep: "t3", kind: "blocks" },
            { dep: "t3", kind: null },
         ]),
      ).toBeNull();
   });
});
