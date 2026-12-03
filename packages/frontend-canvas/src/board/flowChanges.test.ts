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
