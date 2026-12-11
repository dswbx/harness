import { createSessionApi, HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import type { ActionInput } from "@harness/frontend-kit/voice";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Board } from "../board/board";
import { DEFAULT_STYLE } from "../doc/look";
import { makeNote, makeShape } from "../doc/make";
import type { CanvasElement } from "../doc/schema";
import { CanvasStore } from "../store";
import { boardContext, boardText, noteTitle, watchBoard } from "./voice";

let store: CanvasStore;
let board: Board;
let emitted: ActionInput[];
/** Starts the board's sources as a recording does; returns the stop. */
const record = () => {
   emitted = [];
   return watchBoard(board, null, (a) => emitted.push(a));
};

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
   board = new Board(store);
});

afterEach(() => {
   board.dispose();
   store.dispose();
   vi.useRealTimers();
});

const shape = (id: string, label: string, x = 0): CanvasElement =>
   ({
      ...makeShape("rect", { x, y: 0, w: 100, h: 60 }, DEFAULT_STYLE),
      id,
      label,
   }) as CanvasElement;
const line = (a: ActionInput) =>
   `${a.kind} ${a.target?.id ?? ""} ${a.detail === undefined ? "" : JSON.stringify(a.detail)}`.trim();

describe("canvas voice actions", () => {
   it("records the user's changes and selection, not the Agent's, nor sizes the board measured", () => {
      board.apply([{ op: "create", element: shape("r1", "Login") }]);
      board.apply([{ op: "create", element: shape("r2", "Notes", 300) }]);
      const stop = record();

      board.select(["r1"]);
      vi.advanceTimersByTime(300);
      // A drag: one op per frame in one gesture.
      for (let i = 1; i <= 5; i++)
         board.apply([{ op: "move", ids: ["r1"], dx: 10, dy: 0 }], { undoKey: "drag-1" });
      board.applyStyle({ color: "red" });
      board.apply([{ op: "update", id: "r1", patch: { label: "Log" } }], { undoKey: "edit-1" });
      board.apply([{ op: "update", id: "r1", patch: { label: "Log in" } }], { undoKey: "edit-1" });
      // The Agent moves and deletes; the board notes a measured size: none of it is the user's.
      store.apply([{ op: "move", ids: ["r2"], dx: 50, dy: 0 }], { origin: "thread-1", turn: "t1" });
      store.apply([{ op: "delete", ids: ["r2"] }], { origin: "thread-1", turn: "t1" });
      board.apply([{ op: "update", id: "r1", patch: { measured: { w: 100, h: 61 } } }], {
         undoable: false,
      });

      stop();
      // Each drag frame is its own action here, with the gesture: the recording's log joins them.
      expect(emitted.map(line)).toEqual([
         "el.select r1",
         'el.move r1 {"fromX":0,"fromY":0,"toX":10,"toY":0}',
         'el.move r1 {"fromX":10,"fromY":0,"toX":20,"toY":0}',
         'el.move r1 {"fromX":20,"fromY":0,"toX":30,"toY":0}',
         'el.move r1 {"fromX":30,"fromY":0,"toX":40,"toY":0}',
         'el.move r1 {"fromX":40,"fromY":0,"toX":50,"toY":0}',
         'el.color r1 {"from":"white","to":"red"}',
         'el.edit r1 {"field":"label","before":"Login","after":"Log"}',
         'el.edit r1 {"field":"label","before":"Log","after":"Log in"}',
      ]);
      expect(
         emitted
            .filter((a) => a.kind !== "el.color")
            .slice(1)
            .every((a) => a.gesture),
      ).toBe(true);
   });

   it("describes creates, resizes and deletes, and stops listening with the recording", () => {
      const stop = record();
      board.apply([{ op: "create", element: shape("r1", "Login") }]);
      board.apply([{ op: "update", id: "r1", patch: { w: 120 } }], { undoKey: "size-1" });
      board.apply([{ op: "update", id: "r1", patch: { w: 160, h: 90 } }], { undoKey: "size-1" });
      board.apply([{ op: "delete", ids: ["r1"] }]);
      stop();
      expect(emitted.map((a) => a.text ?? a.kind)).toEqual([
         'created rect "Login" (#r1)',
         'resized rect "Login" (#r1) to 120 x 60',
         'resized rect "Login" (#r1) to 160 x 90',
         "el.delete",
      ]);
      expect(emitted[2]!.detail).toEqual({ fromW: 120, fromH: 60, toW: 160, toH: 90 });
      expect(emitted[3]!.target).toEqual({ id: "r1", label: "Login", type: "rect" });

      const count = emitted.length;
      board.apply([{ op: "create", element: shape("r3", "Later") }]);
      board.select(["r3"]);
      vi.advanceTimersByTime(300);
      expect(emitted).toHaveLength(count);
   });

   it("names what is active: the element being edited, else the selection", () => {
      board.apply([{ op: "create", element: shape("r1", "Login") }]);
      board.apply([{ op: "create", element: shape("r2", "Notes", 300) }]);
      const ctx = () => boardContext(board.ui.get(), board.doc());
      expect(ctx()).toBeNull();
      board.select(["r1"]);
      expect(ctx()).toBe('Selected rect "Login" (#r1)');
      board.select(["r1", "r2"]);
      expect(ctx()).toBe("Selected 2 elements");
   });

   it("names a note by its first line, not its file name", async () => {
      const path = await store.notes.create("\n## **Shopping** list\n- milk");
      board.apply([{ op: "create", element: { ...makeNote(path, { x: 0, y: 0 }), id: "n1" } }]);
      board.select(["n1"]);
      expect(boardContext(board.ui.get(), board.doc(), boardText(board))).toBe(
         'Selected note "Shopping list" (#n1)',
      );
      const stop = record();
      board.select([]);
      vi.advanceTimersByTime(300);
      stop();
      expect(emitted[0]!.target).toEqual({ id: "n1", label: "Shopping list", type: "note" });
   });

   it("reads a note title without Markdown marks; an empty note has none", () => {
      expect(noteTitle("# Plan")).toBe("Plan");
      expect(noteTitle("- [x] buy *milk*")).toBe("buy milk");
      expect(noteTitle("> quote")).toBe("quote");
      expect(noteTitle("1. first")).toBe("first");
      expect(noteTitle("  \n")).toBe("");
      expect(noteTitle(undefined)).toBe("");
   });
});
