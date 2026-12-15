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
   function setupTask(isTask: boolean, isIssue = false) {
      const ui = new UiStore();
      ui.set({ selection: ["a"] });
      const board = {
         ui,
         find: () => undefined,
         openTaskCard: vi.fn(() => isTask),
         openIssuePreview: vi.fn(() => isIssue),
         closeIssuePreview: vi.fn(),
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

   it("Enter on a selected Linear or PR link opens its preview, not edit mode", () => {
      const board = setupTask(false, true);
      press("Enter");
      expect(board.openIssuePreview).toHaveBeenCalledWith("a", true);
      expect(board.startEditing).not.toHaveBeenCalled();
   });

   it("Escape closes an open issue or PR preview first, and keeps the selection", () => {
      const board = setupTask(false);
      board.ui.set({ issuePreview: "a", side: { kind: "task", id: "t1" } });
      press("Escape");
      expect(board.closeIssuePreview).toHaveBeenCalledTimes(1);
      expect(board.closeSide).not.toHaveBeenCalled();
      expect(board.select).not.toHaveBeenCalled();
   });

   it("Escape closes the open task panel first", () => {
      const board = setupTask(true);
      board.ui.set({ side: { kind: "task", id: "t1" } });
      press("Escape");
      expect(board.closeSide).toHaveBeenCalledTimes(1);
      expect(board.select).not.toHaveBeenCalled();
   });
});

describe("useBoardKeys and the camera", () => {
   function setupCamera() {
      const ui = new UiStore();
      const cam = { fit: vi.fn(), zoom100: vi.fn(), center: () => ({ x: 7, y: 9 }) };
      const board = {
         ui,
         find: () => undefined,
         camera: () => cam,
         pasteFrom: vi.fn(() => true),
      };
      renderHook(() => useBoardKeys(board as unknown as Board, { current: null }, () => {}));
      return { board, cam };
   }
   const shift = (code: string) =>
      window.dispatchEvent(
         new KeyboardEvent("keydown", { key: "!", code, shiftKey: true, bubbles: true }),
      );

   it("Shift+1 and Shift+0 go to the camera on screen (an open subcanvas's or the board's)", () => {
      const { cam } = setupCamera();
      shift("Digit1");
      expect(cam.fit).toHaveBeenCalledTimes(1);
      shift("Digit0");
      expect(cam.zoom100).toHaveBeenCalledTimes(1);
   });

   it("a paste lands in the middle of the camera on screen", () => {
      const { board } = setupCamera();
      const e = new Event("paste") as ClipboardEvent;
      document.dispatchEvent(e);
      expect(board.pasteFrom).toHaveBeenCalledWith(undefined, [], { x: 7, y: 9 }, undefined);
   });
});

describe("useBoardKeys in an open subcanvas (ADR 0044)", () => {
   it("F picks the frame tool and ⌘⌥F wraps the selection", () => {
      const ui = new UiStore();
      ui.set({ openFrame: "sub", selection: ["a"] });
      const board = { ui, find: () => undefined, setTool: vi.fn(), wrapSelection: vi.fn() };
      renderHook(() => useBoardKeys(board as unknown as Board, { current: null }, () => {}));
      press("f");
      expect(board.setTool).toHaveBeenCalledWith("frame");
      window.dispatchEvent(
         new KeyboardEvent("keydown", { key: "ƒ", code: "KeyF", metaKey: true, altKey: true }),
      );
      expect(board.wrapSelection).toHaveBeenCalledTimes(1);
   });
});
