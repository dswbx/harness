import {
   createSessionApi,
   HarnessClient,
   type Task,
   type TaskDep,
   type TaskSummary,
} from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Board, newGestureKey } from "../board/board";
import { boardTasks } from "../board/tasks";
import { DEFAULT_STYLE } from "../doc/look";
import { makeTaskCard } from "../doc/make";
import { CanvasStore } from "../store";
import { constrainGesture, depTargetAt, dropDep, finishArrow, snapEnd } from "./useBoardGestures";

const g = (tool: "brace" | "rect", cx: number, cy: number) => ({
   tool,
   sx: 100,
   sy: 100,
   cx,
   cy,
});

describe("constrainGesture for a brace", () => {
   it("a brace drawn with Shift spans only vertically or horizontally", () => {
      expect(constrainGesture(g("brace", 130, 300), true)).toEqual({ x: 100, y: 300 });
      expect(constrainGesture(g("brace", 400, 120), true)).toEqual({ x: 400, y: 100 });
      expect(constrainGesture(g("brace", 130, 300), false)).toEqual({ x: 130, y: 300 });
   });
});

describe("snapEnd with Shift", () => {
   const a = { x: 32, y: 32 };
   it("keeps a square square, its side on the grid", () => {
      expect(snapEnd("rect", a, { x: 100, y: 90 }, true, 16)).toEqual({ x: 96, y: 96 });
      expect(snapEnd("ellipse", a, { x: 0, y: 40 }, true, 16)).toEqual({ x: 0, y: 64 });
   });
   it("keeps a brace on its axis", () => {
      expect(snapEnd("brace", a, { x: 100, y: 40 }, true, 16)).toEqual({ x: 96, y: 32 });
   });
   it("keeps an arrow on its 15 degree step or leaves the end loose", () => {
      // 45 degrees: a grid point is on it.
      expect(snapEnd("arrow", a, { x: 100, y: 101 }, true, 16)).toEqual({ x: 96, y: 96 });
      // 30 degrees: no grid point near it.
      const e = snapEnd("arrow", a, { x: 32 + 100, y: 32 + 57.7 }, true, 16);
      expect(Math.atan2(e.y - a.y, e.x - a.x) * (180 / Math.PI)).toBeCloseTo(30, 0);
   });
   it("snaps both freely without Shift", () => {
      expect(snapEnd("rect", a, { x: 100, y: 90 }, false, 16)).toEqual({ x: 96, y: 96 });
   });
});

// Made up: t2 waits on t1. Cards: t1 at 0, t2 at 400, t3 at 800 (each 240 x 120 or so).
const task = (id: string, deps: TaskDep[] = []) => ({ id, deps }) as unknown as TaskSummary;

let store: CanvasStore;
let board: Board;
let calls: [string, TaskDep[] | null | undefined][];
const cards = {
   t1: makeTaskCard("t1", 0, 0),
   t2: makeTaskCard("t2", 400, 0),
   t3: makeTaskCard("t3", 800, 0),
};
/** The middle of a card, canvas px. */
const mid = (c: (typeof cards)["t1"]) => ({ x: c.x + c.w / 2, y: c.y + c.h / 2 });

beforeEach(async () => {
   const mock = new MockTransport([], []);
   const sid = await new HarnessClient(mock).createSession({
      folder: "/tmp/garden",
      agentId: "codex",
      frontendId: "canvas",
   });
   vi.useFakeTimers();
   calls = [];
   // The task store's deps, as the board's task list starts.
   const deps = new Map<string, TaskDep[]>([["t2", [{ id: "t1", kind: "blocks" }]]]);
   store = new CanvasStore({
      ...createSessionApi(mock, sid),
      readTask: async (id) => ({ id, deps: deps.get(id) ?? [] }) as Task,
      updateTask: async (id, patch) => {
         calls.push([id, patch.deps]);
         deps.set(id, patch.deps ?? []);
         return {} as Task;
      },
   });
   await store.load();
   board = new Board(store);
   board.watchNotices();
   board.tasks = boardTasks(
      [task("t1"), task("t2", [{ id: "t1", kind: "blocks" }]), task("t3")],
      async () => {},
   );
   board.apply(Object.values(cards).map((element) => ({ op: "create", element })));
});

afterEach(() => {
   board.dispose();
   store.dispose();
   vi.useRealTimers();
});

describe("dependency drag from a task card's handle", () => {
   it("a drop on another task card makes that task wait on this one (blocks), as an undo step", async () => {
      expect(await dropDep(board, cards.t2.id, mid(cards.t3), false)).toBe(true);
      expect(calls).toEqual([["t3", [{ id: "t2", kind: "blocks" }]]]);
      board.undo();
      await vi.waitFor(() => expect(calls.at(-1)).toEqual(["t3", []]));
   });

   it("Alt held at drop makes a follow-up; an existing dependency changes its kind", async () => {
      await dropDep(board, cards.t2.id, mid(cards.t3), true);
      expect(calls.at(-1)).toEqual(["t3", [{ id: "t2", kind: "follow_up" }]]);
      await dropDep(board, cards.t1.id, mid(cards.t2), true);
      expect(calls.at(-1)).toEqual(["t2", [{ id: "t1", kind: "follow_up" }]]);
   });

   it("a loop target is red and a drop there does nothing", async () => {
      // t2 waits on t1: t1 waiting on t2 would be a loop.
      expect(depTargetAt(board, cards.t2.id, mid(cards.t1))).toEqual({
         id: cards.t1.id,
         loop: true,
      });
      expect(depTargetAt(board, cards.t2.id, mid(cards.t3))).toEqual({
         id: cards.t3.id,
         loop: false,
      });
      expect(await dropDep(board, cards.t2.id, mid(cards.t1), false)).toBe(false);
      expect(calls).toEqual([]);
   });

   it("a drop on the empty board or on the card itself does nothing", async () => {
      expect(await dropDep(board, cards.t1.id, { x: 0, y: 900 }, false)).toBe(false);
      expect(await dropDep(board, cards.t1.id, mid(cards.t1), false)).toBe(false);
      expect(calls).toEqual([]);
      expect(store.getSnapshot().canUndo).toBe(true); // Only the cards placed in setup.
   });
});

describe("the arrow tool between task cards", () => {
   const draw = (alt: boolean) =>
      finishArrow(board, mid(cards.t1), mid(cards.t3), {
         line: false,
         alt,
         style: DEFAULT_STYLE,
         key: newGestureKey("create"),
      });
   const arrows = () => store.getSnapshot().doc.elements.filter((e) => e.type === "arrow");

   it("makes a dependency, not an arrow", async () => {
      board.setTool("arrow");
      draw(false);
      await vi.waitFor(() => expect(calls).toEqual([["t3", [{ id: "t1", kind: "blocks" }]]]));
      expect(arrows()).toEqual([]);
      expect(board.ui.get().tool).toBe("select");
   });

   it("with Alt held makes a plain arrow", () => {
      draw(true);
      expect(calls).toEqual([]);
      expect(arrows()).toHaveLength(1);
   });
});
