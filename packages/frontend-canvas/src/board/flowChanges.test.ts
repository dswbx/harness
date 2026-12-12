import { createSessionApi, HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import type { NodeChangeset } from "@xyflow/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_STYLE } from "../doc/look";
import { makeArrow, makeShape } from "../doc/make";
import { CanvasStore } from "../store";
import { Board } from "./board";
import { type FlowNode, pointId } from "./flow";
import { applyNodeChanges } from "./flowChanges";

let store: CanvasStore;
let board: Board;

beforeEach(async () => {
   const mock = new MockTransport([], []);
   const sid = await new HarnessClient(mock).createSession({
      folder: "/tmp/trips",
      agentId: "codex",
      frontendId: "canvas",
   });
   vi.useFakeTimers();
   store = new CanvasStore(createSessionApi(mock, sid));
   await store.load();
   board = new Board(store);
});

afterEach(() => {
   board.dispose();
   store.dispose();
   vi.useRealTimers();
});

const els = () => store.getSnapshot().doc.elements;
const drag = (id: string, x: number, y: number) =>
   applyNodeChanges(board, [
      { type: "position", id, position: { x, y }, dragging: true },
   ] as unknown as NodeChangeset<FlowNode>);

describe("drag with Shift", () => {
   it("locks a moved element to the dominant axis from the drag start", () => {
      const r = makeShape("rect", { x: 10, y: 20, w: 50, h: 50 }, DEFAULT_STYLE);
      board.apply([{ op: "create", element: r }]);
      board.ui.set({ gesture: "g1", shift: true });
      drag(r.id, 40, 25);
      expect(els()[0]).toMatchObject({ x: 40, y: 20 });
      drag(r.id, 42, 90);
      expect(els()[0]).toMatchObject({ x: 10, y: 90 });
   });

   it("moves freely without Shift", () => {
      const r = makeShape("rect", { x: 10, y: 20, w: 50, h: 50 }, DEFAULT_STYLE);
      board.apply([{ op: "create", element: r }]);
      board.ui.set({ gesture: "g2", shift: false });
      drag(r.id, 40, 25);
      expect(els()[0]).toMatchObject({ x: 40, y: 25 });
   });

   it("snaps a dragged loose arrow end to 15 degrees around the other end", () => {
      const a = makeArrow({ x: 0, y: 0 }, { x: 100, y: 0 }, DEFAULT_STYLE);
      board.apply([{ op: "create", element: a }]);
      board.ui.set({ gesture: "g3", shift: true });
      drag(pointId(a.id, "to"), 100, 4);
      expect(els()[0]).toMatchObject({ to: { y: 0 } });
   });
});

describe("drag in a Group", () => {
   it("moves the whole Group when an unselected member is dragged, in one undo step", () => {
      const a = makeShape("rect", { x: 0, y: 0, w: 50, h: 50 }, DEFAULT_STYLE);
      const b = makeShape("rect", { x: 100, y: 0, w: 50, h: 50 }, DEFAULT_STYLE);
      const c = makeShape("rect", { x: 300, y: 0, w: 50, h: 50 }, DEFAULT_STYLE);
      board.apply([a, b, c].map((element) => ({ op: "create" as const, element })));
      board.select([a.id, b.id]);
      board.groupSelection();
      board.select([c.id]);
      const at = () => els().map((e) => [e.x, e.y]);
      board.ui.set({ gesture: "g-group" });
      // React Flow moved only the pressed member, the Group was not selected yet.
      drag(a.id, 10, 5);
      drag(a.id, 20, 10);
      expect(at()).toEqual([
         [20, 10],
         [120, 10],
         [300, 0],
      ]);
      // Members React Flow moves itself are not moved twice.
      drag(a.id, 30, 10);
      applyNodeChanges(board, [
         { type: "position", id: a.id, position: { x: 40, y: 10 }, dragging: true },
         { type: "position", id: b.id, position: { x: 140, y: 10 }, dragging: true },
      ] as unknown as NodeChangeset<FlowNode>);
      expect(at()).toEqual([
         [40, 10],
         [140, 10],
         [300, 0],
      ]);
      board.ui.set({ gesture: null });
      board.undo();
      expect(at()).toEqual([
         [0, 0],
         [100, 0],
         [300, 0],
      ]);
   });
});

describe("snap to grid", () => {
   const move = (changes: unknown[], snap: number | null) =>
      applyNodeChanges(board, changes as unknown as NodeChangeset<FlowNode>, snap);
   const rect = (x: number, y: number, w = 50, h = 50) => {
      const r = makeShape("rect", { x, y, w, h }, DEFAULT_STYLE);
      board.apply([{ op: "create", element: r }]);
      return r;
   };

   it("puts a dragged element's corner on the grid", () => {
      const r = rect(0, 0);
      board.ui.set({ gesture: "s1" });
      move([{ type: "position", id: r.id, position: { x: 37, y: 21 }, dragging: true }], 16);
      expect(els()[0]).toMatchObject({ x: 32, y: 16 });
   });

   it("moves free when snap is off", () => {
      const r = rect(0, 0);
      board.ui.set({ gesture: "s2" });
      move([{ type: "position", id: r.id, position: { x: 37, y: 21 }, dragging: true }], null);
      expect(els()[0]).toMatchObject({ x: 37, y: 21 });
   });

   it("shifts a selection by one offset, keeping its layout", () => {
      const a = rect(0, 0);
      const b = rect(103, 5);
      board.ui.set({ gesture: "s3" });
      move(
         [
            { type: "position", id: a.id, position: { x: 37, y: 21 }, dragging: true },
            { type: "position", id: b.id, position: { x: 140, y: 26 }, dragging: true },
         ],
         16,
      );
      expect(els().map((e) => [e.x, e.y])).toEqual([
         [32, 16],
         [135, 21],
      ]);
   });

   it("puts the edges of a resize on the grid", () => {
      const r = rect(32, 32, 64, 64);
      board.ui.set({ gesture: "s4" });
      // Right and bottom handles: the corner stays, the size lands on the grid.
      move(
         [{ type: "dimensions", id: r.id, dimensions: { width: 83, height: 52 }, resizing: true }],
         16,
      );
      expect(els()[0]).toMatchObject({ x: 32, y: 32, w: 80, h: 48 });
      // Left handle: x moves, the right edge stays near it.
      move(
         [
            { type: "position", id: r.id, position: { x: 21, y: 32 } },
            { type: "dimensions", id: r.id, dimensions: { width: 91, height: 48 }, resizing: true },
         ],
         16,
      );
      expect(els()[0]).toMatchObject({ x: 16, y: 32, w: 96, h: 48 });
   });

   it("keeps a resized element at least one cell big", () => {
      const r = rect(0, 0, 64, 64);
      board.ui.set({ gesture: "s5" });
      move(
         [{ type: "dimensions", id: r.id, dimensions: { width: 2, height: 3 }, resizing: true }],
         16,
      );
      expect(els()[0]).toMatchObject({ w: 16, h: 16 });
   });
});
