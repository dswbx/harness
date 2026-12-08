import {
   createSessionApi,
   HarnessClient,
   type Task,
   type TaskDep,
   type TaskSummary,
} from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Board } from "../board/board";
import { boardTasks } from "../board/tasks";
import { makeTaskCard } from "../doc/make";
import { CanvasStore } from "../store";
import { drag } from "./FrameOverlay";
import { useBoardGestures } from "./useBoardGestures";

// Screen px are canvas px here: the board is not mounted.
vi.mock("@xyflow/react", async (orig) => ({
   ...(await orig<typeof import("@xyflow/react")>()),
   useReactFlow: () => ({ screenToFlowPosition: (p: { x: number; y: number }) => p }),
}));

/** A press as React passes it to a handler. */
const press = (target: Element, x: number, y: number) =>
   ({
      target,
      button: 0,
      clientX: x,
      clientY: y,
      preventDefault: () => {},
      stopPropagation: () => {},
      nativeEvent: { stopPropagation: () => {} },
   }) as unknown as ReactPointerEvent;

const fire = (type: string, x: number, y: number) =>
   act(() => {
      window.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y }));
   });

// Made up: two task cards, nothing between them.
const cards = { t1: makeTaskCard("t1", 0, 0), t3: makeTaskCard("t3", 800, 0) };
const mid = (c: (typeof cards)["t1"]) => ({ x: c.x + c.w / 2, y: c.y + c.h / 2 });

let store: CanvasStore;
let board: Board;
let calls: string[];
let wrap: HTMLDivElement;

beforeEach(async () => {
   const mock = new MockTransport([], []);
   const sid = await new HarnessClient(mock).createSession({
      folder: "/tmp/garden",
      agentId: "codex",
      frontendId: "canvas",
   });
   calls = [];
   store = new CanvasStore({
      ...createSessionApi(mock, sid),
      readTask: async (id) => ({ id, deps: [] as TaskDep[] }) as Task,
      updateTask: async (id) => {
         calls.push(id);
         return {} as Task;
      },
   });
   await store.load();
   board = new Board(store);
   board.tasks = boardTasks(
      [{ id: "t1", deps: [] } as unknown as TaskSummary, { id: "t3", deps: [] } as never],
      async () => {},
   );
   board.apply(Object.values(cards).map((element) => ({ op: "create", element })));
   wrap = document.createElement("div");
   document.body.append(wrap);
});

afterEach(() => {
   cleanup();
   wrap.remove();
   board.dispose();
   store.dispose();
});

const count = () => store.getSnapshot().doc.elements.length;

describe("a cancelled pointer ends a board drag without applying it", () => {
   it("drawing a new element", () => {
      const { result } = renderHook(() =>
         useBoardGestures(board, { current: wrap }, "rect", false),
      );
      const before = count();
      act(() => result.current.onPointerDownCapture(press(wrap, 100, 400)));
      fire("pointermove", 300, 600);
      fire("pointercancel", 300, 600);
      expect(result.current.preview).toBeNull();
      // A later release anywhere draws nothing.
      fire("pointerup", 500, 700);
      expect(count()).toBe(before);
   });

   it("a Dependency drag from a task card's handle", async () => {
      const handle = document.createElement("div");
      handle.setAttribute("data-dep-from", cards.t1.id);
      wrap.append(handle);
      const { result } = renderHook(() =>
         useBoardGestures(board, { current: wrap }, "select", false),
      );
      const start = mid(cards.t1);
      const end = mid(cards.t3);
      act(() => result.current.onPointerDownCapture(press(handle, start.x, start.y)));
      fire("pointermove", end.x, end.y);
      expect(board.ui.get().depTarget?.id).toBe(cards.t3.id);
      fire("pointercancel", end.x, end.y);
      expect(board.ui.get().depTarget).toBeNull();
      fire("pointerup", end.x, end.y);
      await new Promise((r) => setTimeout(r, 0));
      expect(calls).toEqual([]);
   });

   it("moving or resizing a frame overlay", () => {
      const moves: number[][] = [];
      const ends: string[] = [];
      drag(
         press(wrap, 0, 0),
         (dx, dy) => moves.push([dx, dy]),
         () => ends.push("end"),
         () => ends.push("cancel"),
      );
      fire("pointermove", 10, 20);
      fire("pointercancel", 10, 20);
      fire("pointermove", 30, 40);
      fire("pointerup", 30, 40);
      expect(moves).toEqual([[10, 20]]);
      expect(ends).toEqual(["cancel"]);
   });
});
