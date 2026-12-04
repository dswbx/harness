import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Board } from "../board/board";
import { UiStore } from "../board/uiState";
import { useBoardKeys } from "./useBoardKeys";

vi.mock("@xyflow/react", () => ({ useReactFlow: () => ({}) }));

afterEach(cleanup);

function setup(depLine: string | null) {
   const ui = new UiStore();
   ui.set({ depLine, selection: depLine ? [] : ["a"] });
   const board = {
      ui,
      find: () => undefined,
      removeDepLine: vi.fn(),
      deleteSelection: vi.fn(),
      selectDepLine: vi.fn(),
      select: vi.fn(),
   };
   renderHook(() => useBoardKeys(board as unknown as Board, { current: null }, () => {}));
   return board;
}

const press = (key: string) =>
   window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));

describe("useBoardKeys with a selected Dependency Line", () => {
   it("Delete and Backspace remove the line's dependency, not elements", () => {
      const board = setup("dep:t1>t2");
      press("Delete");
      press("Backspace");
      expect(board.removeDepLine).toHaveBeenCalledTimes(2);
      expect(board.deleteSelection).not.toHaveBeenCalled();
   });

   it("Escape deselects the line", () => {
      const board = setup("dep:t1>t2");
      press("Escape");
      expect(board.selectDepLine).toHaveBeenCalledWith(null);
      expect(board.select).not.toHaveBeenCalled();
   });

   it("without a selected line, Delete deletes the selection", () => {
      const board = setup(null);
      press("Delete");
      expect(board.deleteSelection).toHaveBeenCalledTimes(1);
      expect(board.removeDepLine).not.toHaveBeenCalled();
   });
});

describe("useBoardKeys and the task panel", () => {
   function setupTask(isTask: boolean) {
      const ui = new UiStore();
      ui.set({ selection: ["a"] });
      const board = {
         ui,
         find: () => undefined,
         openTaskCard: vi.fn(() => isTask),
         startEditing: vi.fn(),
         closeSide: vi.fn(),
         select: vi.fn(),
      };
      renderHook(() => useBoardKeys(board as unknown as Board, { current: null }, () => {}));
      return board;
   }

   it("Enter on a selected task card opens its task panel, not edit mode", () => {
      const board = setupTask(true);
      press("Enter");
      expect(board.openTaskCard).toHaveBeenCalledWith("a");
      expect(board.startEditing).not.toHaveBeenCalled();
   });

   it("Enter on another element goes to edit mode", () => {
      const board = setupTask(false);
      press("Enter");
      expect(board.startEditing).toHaveBeenCalledWith("a");
   });

   it("Escape closes the open task panel first", () => {
      const board = setupTask(true);
      board.ui.set({ side: { kind: "task", id: "t1" } });
      press("Escape");
      expect(board.closeSide).toHaveBeenCalledTimes(1);
      expect(board.select).not.toHaveBeenCalled();
   });
});
