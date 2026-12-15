import { createSessionApi, HarnessClient } from "@harness/api";
import { MockTransport } from "@harness/api/mock";
import { TooltipProvider } from "@harness/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Board, BoardContext, useBoard, useDoc } from "../board/board";
import { makeComment } from "../doc/comment";
import type { CommentElement, PinAnchor } from "../doc/schema";
import { CanvasStore } from "../store";
import { CommentDraft, CommentThread } from "./CommentThread";

let store: CanvasStore;
let board: Board;

beforeEach(async () => {
   const mock = new MockTransport([], []);
   const sid = await new HarnessClient(mock).createSession({
      folder: "/tmp/trips",
      agentId: "codex",
      frontendId: "canvas",
   });
   store = new CanvasStore(createSessionApi(mock, sid));
   await store.load();
   board = new Board(store);
});

afterEach(() => {
   cleanup();
   board.dispose();
   store.dispose();
});

const comments = () =>
   store.getSnapshot().doc.elements.filter((e): e is CommentElement => e.type === "comment");

/** The thread of comment `id` as it is in the document now (as `CommentLayer` passes it). */
function Live({ id, onClose }: { id: string; onClose: () => void }) {
   const c = useDoc(useBoard()).elements.find((e) => e.id === id);
   return c?.type === "comment" ? <CommentThread comment={c} onClose={onClose} /> : null;
}

const wrap = (node: React.ReactNode) =>
   render(
      <TooltipProvider>
         <BoardContext.Provider value={board}>{node}</BoardContext.Provider>
      </TooltipProvider>,
   );

/** A comment with `text` on the board, its thread shown. */
function showThread(text = "Which tent?") {
   // Made up.
   const c = makeComment(board.doc(), { x: 10, y: 10 }, text)!;
   board.apply([{ op: "create", element: c }]);
   const onClose = vi.fn();
   wrap(<Live id={c.id} onClose={onClose} />);
   return { id: c.id, onClose };
}

const reply = () => screen.getByRole("textbox", { name: "Comment" });

const openMenu = (i = 0) =>
   fireEvent.pointerDown(screen.getAllByRole("button", { name: "Message actions" })[i]!, {
      button: 0,
      ctrlKey: false,
      pointerType: "mouse",
   });

describe("CommentThread", () => {
   it("Enter posts a reply (one undo step), Shift+Enter makes a new line", () => {
      showThread();
      const box = reply();
      fireEvent.change(box, { target: { value: "The green one" } });
      fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
      expect(comments()[0]!.messages).toHaveLength(1);
      fireEvent.keyDown(box, { key: "Enter" });
      expect(comments()[0]!.messages.map((m) => m.text)).toEqual(["Which tent?", "The green one"]);
      expect((box as HTMLTextAreaElement).value).toBe("");
      expect(screen.getByText("The green one")).toBeTruthy();
      // An empty reply sends nothing.
      fireEvent.keyDown(box, { key: "Enter" });
      expect(comments()[0]!.messages).toHaveLength(2);
      act(() => board.undo());
      expect(comments()[0]!.messages).toHaveLength(1);
   });

   it("Escape closes the card", () => {
      const { onClose } = showThread();
      fireEvent.keyDown(reply(), { key: "Escape" });
      expect(onClose).toHaveBeenCalledOnce();
   });

   it("Edit changes a message in place and marks it edited; Escape cancels the edit", () => {
      const { onClose } = showThread();
      openMenu();
      fireEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
      const edit = screen.getByRole("textbox", { name: "Edit message" });
      fireEvent.change(edit, { target: { value: "Which stove?" } });
      fireEvent.keyDown(edit, { key: "Escape" });
      expect(onClose).not.toHaveBeenCalled();
      expect(comments()[0]!.messages[0]!.text).toBe("Which tent?");
      expect(screen.queryByRole("textbox", { name: "Edit message" })).toBeNull();

      openMenu();
      fireEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
      const again = screen.getByRole("textbox", { name: "Edit message" });
      fireEvent.change(again, { target: { value: "Which stove?" } });
      fireEvent.keyDown(again, { key: "Enter" });
      expect(comments()[0]!.messages[0]).toMatchObject({ text: "Which stove?" });
      expect(comments()[0]!.messages[0]!.edited).toBeTypeOf("number");
      expect(screen.getByText("· edited")).toBeTruthy();
   });

   it("Delete removes a message; deleting the last one removes the comment", () => {
      const { id } = showThread();
      fireEvent.change(reply(), { target: { value: "The green one" } });
      fireEvent.keyDown(reply(), { key: "Enter" });
      openMenu(0);
      fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
      expect(comments()[0]!.messages.map((m) => m.text)).toEqual(["The green one"]);
      openMenu(0);
      fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
      expect(store.getSnapshot().doc.elements.some((e) => e.id === id)).toBe(false);
   });

   it("Resolve and Reopen", () => {
      showThread();
      fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
      expect(comments()[0]!.resolved).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "Reopen" }));
      expect(comments()[0]!.resolved).toBe(false);
   });
});

describe("CommentDraft", () => {
   const showDraft = (anchor: PinAnchor = { x: 40, y: 50 }) => {
      board.startComment(anchor);
      const onClose = vi.fn();
      wrap(<CommentDraft anchor={anchor} onClose={onClose} />);
      return { onClose, box: screen.getByRole("textbox", { name: "Add a comment" }) };
   };

   it("Post makes the comment and opens its thread", () => {
      const { box } = showDraft();
      fireEvent.change(box, { target: { value: "Camp here?" } });
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      const [c] = comments();
      expect(c).toMatchObject({ anchor: { x: 40, y: 50 }, messages: [{ text: "Camp here?" }] });
      expect(board.ui.get().side).toEqual({ kind: "comment", id: c!.id });
   });

   it("Enter with an empty text posts nothing; Escape closes and leaves nothing", () => {
      const { box, onClose } = showDraft();
      fireEvent.keyDown(box, { key: "Enter" });
      expect(comments()).toEqual([]);
      fireEvent.keyDown(box, { key: "Escape" });
      expect(onClose).toHaveBeenCalledOnce();
      expect(comments()).toEqual([]);
   });
});
