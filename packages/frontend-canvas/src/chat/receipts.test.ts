import { createSessionApi, HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { changedIds, countChanges, receiptLabel } from "../doc/changes";
import type { Op } from "../doc/ops";
import type { CanvasElement } from "../doc/schema";
import { CanvasStore } from "../store";
import { Receipts, turnAnchors } from "./receipts";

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
const create = (id: string): Op => ({ op: "create", element: rect(id) });

describe("countChanges", () => {
   it("counts each element once, by what happened to it", () => {
      const c = countChanges([
         create("a"),
         create("b"),
         { op: "move", ids: ["x", "y"], dx: 5, dy: 0 },
         { op: "move", ids: ["x"], dx: 5, dy: 0 },
         { op: "update", id: "y", patch: { x: 3, y: 4 } },
         { op: "update", id: "z", patch: { label: "new" } },
         { op: "delete", ids: ["d"] },
      ]);
      expect(c).toEqual({ created: ["a", "b"], moved: ["x", "y"], edited: ["z"], deleted: ["d"] });
      expect(receiptLabel(c)).toBe("Canvas: +2 elements, moved 2, edited 1, deleted 1");
      expect(changedIds(c)).toEqual(["a", "b", "x", "y", "z"]);
   });

   it("a made element counts as made, however it changed after", () => {
      const c = countChanges([
         create("a"),
         { op: "move", ids: ["a"], dx: 1, dy: 1 },
         { op: "update", id: "a", patch: { label: "x" } },
         { op: "connect", id: "a", end: "to", target: { x: 0, y: 0 } },
      ]);
      expect(c).toEqual({ created: ["a"], moved: [], edited: [], deleted: [] });
   });

   it("made and deleted is nothing; changed and deleted is deleted", () => {
      const c = countChanges([
         create("a"),
         { op: "move", ids: ["b"], dx: 1, dy: 0 },
         { op: "update", id: "c", patch: { label: "x" } },
         { op: "delete", ids: ["a", "b", "c"] },
      ]);
      expect(c).toEqual({ created: [], moved: [], edited: [], deleted: ["b", "c"] });
      expect(receiptLabel(countChanges([create("a"), { op: "delete", ids: ["a"] }]))).toBeNull();
   });

   it("an element moved and edited counts as edited; reorder and connect are edits", () => {
      const c = countChanges([
         { op: "move", ids: ["a"], dx: 1, dy: 0 },
         { op: "update", id: "a", patch: { w: 20 } },
         { op: "reorder", ids: ["r"], to: "front" },
         { op: "connect", id: "k", end: "from", target: { element: "a" } },
      ]);
      expect(c).toEqual({ created: [], moved: [], edited: ["a", "r", "k"], deleted: [] });
   });

   it("says one element in the singular", () => {
      expect(receiptLabel(countChanges([create("a")]))).toBe("Canvas: +1 element");
      expect(receiptLabel(countChanges([{ op: "move", ids: ["a"], dx: 1, dy: 0 }]))).toBe(
         "Canvas: moved 1",
      );
   });
});

describe("Receipts", () => {
   let store: CanvasStore;
   beforeEach(async () => {
      const mock = new MockTransport([], []);
      const sid = await new HarnessClient(mock).createSession({
         folder: "/tmp/garden",
         agentId: "codex",
         frontendId: "canvas",
      });
      vi.useFakeTimers();
      store = new CanvasStore(createSessionApi(mock, sid));
      await store.load();
      return () => {
         store.dispose();
         vi.useRealTimers();
      };
   });
   const ids = () => store.getSnapshot().doc.elements.map((e) => e.id);

   const at = (pairs: [string, string][]) => new Map(pairs);

   it("makes one receipt per ended Turn from the Agent's changes, and none for the user's", () => {
      const r = new Receipts(store);
      store.apply([create("u")]);
      const anchors = at([
         ["T1", "row2"],
         ["T2", "row3"],
         ["S1", "row9"],
      ]);
      expect(r.list("t1", anchors, null)).toEqual([]);
      store.apply([create("a")], { origin: "t1", turn: "T1" });
      store.apply([create("b")], { origin: "t1", turn: "T1" });
      store.apply([create("side")], { origin: "t2", turn: "S1" });
      // The next Turn is its own receipt, also when no View saw the first one end.
      store.apply([{ op: "move", ids: ["a"], dx: 5, dy: 0 }], { origin: "t1", turn: "T2" });
      expect(r.list("t1", anchors, "T2")).toEqual([
         expect.objectContaining({ anchor: "row2", label: "Canvas: +2 elements", undone: false }),
      ]);
      expect(r.list("t1", anchors, null).map((x) => [x.anchor, x.label])).toEqual([
         ["row2", "Canvas: +2 elements"],
         ["row3", "Canvas: moved 1"],
      ]);
      expect(r.list("t2", anchors, null).map((x) => x.label)).toEqual(["Canvas: +1 element"]);
      // A Turn whose row is not known, and a change without a Turn, show none.
      store.apply([create("c")], { origin: "t1", turn: "T9" });
      store.apply([create("d")], { origin: "t1" });
      expect(r.list("t1", anchors, null)).toHaveLength(2);
   });

   it("undoes a Turn's changes as one step, also after the user changed more", () => {
      const r = new Receipts(store);
      const seen = vi.fn();
      r.subscribe(seen);
      store.apply([create("a")], { origin: "t1", turn: "T1" });
      store.apply([create("u")]);
      store.apply([create("b")], { origin: "t1", turn: "T1" });
      expect(seen).toHaveBeenCalledTimes(2);
      const anchors = at([["T1", "row"]]);
      const receipt = r.list("t1", anchors, null)[0]!;
      expect(r.undo(receipt)).toBe(true);
      expect(ids()).toEqual(["u"]);
      expect(r.list("t1", anchors, null)[0]?.undone).toBe(true);
      expect(r.undo(receipt)).toBe(false);
      // The user's own step is still on the undo stack.
      store.undo();
      expect(ids()).toEqual([]);
   });

   it("two calls of different Turns are two undo steps; calls without a Turn each their own", () => {
      store.apply([create("a")], { origin: "t1", turn: "T1" });
      store.apply([create("b")], { origin: "t1", turn: "T2" });
      store.apply([create("c")], { origin: "t1" });
      store.apply([create("d")], { origin: "t1" });
      store.undo();
      expect(ids()).toEqual(["a", "b", "c"]);
      store.undo();
      store.undo();
      expect(ids()).toEqual(["a"]);
   });
});

describe("turnAnchors", () => {
   it("maps each Turn to its last row, from its user row to the next one", () => {
      const rows = [
         { id: "old", type: "agent" },
         { id: "u1", type: "user", turnId: "T1" },
         { id: "a1", type: "agent" },
         { id: "g1", type: "tools" },
         { id: "u2", type: "user", turnId: "T2" },
         { id: "u3", type: "user" },
         { id: "a3", type: "agent" },
      ];
      expect([...turnAnchors(rows)]).toEqual([
         ["T1", "g1"],
         ["T2", "u2"],
      ]);
   });
});
