import { type RefObject, useEffect } from "react";
import type { Board } from "../board/board";
import { hasTextSelection, isTyping, shortcutFor } from "../board/keys";
import { isPlaceTool, type PlaceTool } from "../board/uiState";

/**
 * Keyboard and clipboard for the board `wrap`: shortcuts, Space to pan, and the copy and paste
 * events. One effect, because a paste (cut) shortcut and its clipboard event share a fallback timer. The
 * zoom keys and a paste go to the camera on screen (`Board.camera`): an open subcanvas's, else the
 * board's.
 */
export function useBoardKeys(
   board: Board,
   wrap: RefObject<HTMLDivElement | null>,
   /** Puts what place tool `tool` makes in the middle of the view. */
   placeAtCenter: (tool: PlaceTool) => void,
) {
   useEffect(() => {
      /**
       * The board takes keys while the focus is in it, in its frame overlay, or nowhere; not in the
       * sidebar or a dialog.
       */
      const focused = () => {
         const a = document.activeElement;
         return (
            !a ||
            a === document.body ||
            !!wrap.current?.contains(a) ||
            !!a.closest?.(".cv-frame-overlay")
         );
      };
      let pasteFallback: ReturnType<typeof setTimeout> | undefined;
      let cutFallback: ReturnType<typeof setTimeout> | undefined;
      const keydown = (e: KeyboardEvent) => {
         if (!focused()) return;
         const ui = board.ui.get();
         if (e.key === "Shift" && !ui.shift) board.ui.set({ shift: true });
         if (e.code === "Space" && !ui.editing && !isTyping(e.target) && !e.metaKey && !e.ctrlKey) {
            if (!ui.space) board.ui.set({ space: true });
            return;
         }
         const editing = ui.editing
            ? board.find(ui.editing.id)?.type === "terminal"
               ? "terminal"
               : true
            : false;
         const sc = shortcutFor(e, editing);
         if (!sc) return;
         const prevent = () => e.preventDefault();
         switch (sc.kind) {
            case "escape":
               if (ui.editing) {
                  prevent();
                  e.stopPropagation();
                  // Escape drops a link chip's text draft; Cmd+Enter keeps it.
                  board.stopEditing(e.key !== "Escape");
                  wrap.current?.focus({ preventScroll: true });
               } else if (ui.issuePreview) board.closeIssuePreview();
               else if (ui.side) board.closeSide();
               // In the frame overlay a drawing tool goes first, so it does not carry over to the board.
               else if (ui.openFrame && ui.tool !== "select") board.setTool("select");
               else if (ui.openFrame) board.closeFrame();
               else if (ui.finder) board.ui.set({ finder: false });
               else if (ui.comments) board.ui.set({ comments: false });
               else if (ui.tool !== "select") board.setTool("select");
               else if (ui.depLine) board.selectDepLine(null);
               else board.select([]);
               return;
            case "tool":
               // A place tool's key again: its element goes in the middle of the view.
               if (ui.tool === sc.tool && isPlaceTool(sc.tool)) {
                  prevent();
                  return placeAtCenter(sc.tool);
               }
               return board.setTool(sc.tool);
            case "iconPicker":
               prevent();
               return board.ui.set({ iconPicker: true });
            case "taskPicker":
               prevent();
               return board.ui.set({ taskPicker: true });
            case "delete":
               prevent();
               // A selected Dependency Line: its dependency goes (ADR 0041).
               if (ui.depLine) return board.removeDepLine();
               return board.deleteSelection();
            case "undo":
               prevent();
               return board.undo();
            case "redo":
               prevent();
               return board.redo();
            case "copy": {
               // Selected text (e.g. in the chat) is the browser's to copy.
               if (hasTextSelection(window.getSelection())) return;
               // The copy event writes the clipboard; this also covers a webview that sends none.
               const text = board.copy();
               if (text) void navigator.clipboard?.writeText(text).catch(() => {});
               return;
            }
            case "cut":
               if (hasTextSelection(window.getSelection())) return;
               // The cut event cuts (with the html); without one, cut here.
               clearTimeout(cutFallback);
               cutFallback = setTimeout(() => {
                  const text = board.cut();
                  if (text) void navigator.clipboard?.writeText(text).catch(() => {});
               }, 100);
               return;
            case "paste":
               // The paste event brings the clipboard; without one, paste what this board copied.
               clearTimeout(pasteFallback);
               pasteFallback = setTimeout(() => {
                  const text = board.lastCopied();
                  if (text) board.paste(text);
               }, 100);
               return;
            case "duplicate":
               prevent();
               return board.duplicate();
            case "group":
               prevent();
               return board.groupSelection();
            case "ungroup":
               prevent();
               return board.ungroupSelection();
            case "wrapFrame":
               prevent();
               return board.wrapSelection();
            case "selectAll":
               prevent();
               return board.selectAll();
            case "front":
               return board.reorder("front");
            case "back":
               return board.reorder("back");
            case "edit": {
               // Enter with a place tool (Icon and Task once picked): in the middle of the view.
               if (isPlaceTool(ui.tool)) {
                  prevent();
                  if ((ui.tool === "icon" || ui.tool === "task") && !ui.armed) return;
                  return placeAtCenter(ui.tool);
               }
               const sel = ui.selection;
               if (sel.length !== 1) return;
               prevent();
               // A task card opens its task panel (ADR 0041), a Linear link its issue preview;
               // other elements go to edit mode.
               if (board.openTaskCard(sel[0]!) || board.openIssuePreview(sel[0]!, true)) return;
               return board.startEditing(sel[0]!);
            }
            case "exportImage":
               prevent();
               return board.exporter?.open();
            case "copyImage":
               if (hasTextSelection(window.getSelection())) return;
               prevent();
               return board.exporter?.copy();
            case "zoomFit":
               prevent();
               return board.camera()?.fit();
            case "zoom100":
               prevent();
               return board.camera()?.zoom100();
         }
      };
      const keyup = (e: KeyboardEvent) => {
         if (e.code === "Space" && board.ui.get().space) board.ui.set({ space: false });
         if (e.key === "Shift" && board.ui.get().shift) board.ui.set({ shift: false });
      };
      const blur = () => {
         const { space, shift } = board.ui.get();
         if (space || shift) board.ui.set({ space: false, shift: false });
      };
      const ours = (e: Event) => focused() && !isTyping(e.target) && !board.ui.get().editing;
      // WebKit enables the menu's Copy and Paste only when the page asks for them.
      const before = (e: Event) => {
         if (ours(e)) e.preventDefault();
      };
      const copy = (e: ClipboardEvent) => {
         if (!ours(e) || hasTextSelection(window.getSelection()) || !e.clipboardData) return;
         if (e.type === "cut") clearTimeout(cutFallback);
         // The html first: a cut deletes the selection.
         const html = board.copyHtml();
         const text = e.type === "cut" ? board.cut() : board.copy();
         if (!text) return;
         e.clipboardData.setData("text/plain", text);
         if (html) e.clipboardData.setData("text/html", html);
         e.preventDefault();
      };
      // Board elements first (our own copy), else images, files and links from the clipboard: at the
      // mouse when it is over the board, else in the middle of the view (`CameraTarget.pasteAt`).
      const paste = (e: ClipboardEvent) => {
         if (!ours(e)) return;
         clearTimeout(pasteFallback);
         const text = e.clipboardData?.getData("text/plain");
         const files = [...(e.clipboardData?.files ?? [])];
         const cam = board.camera();
         const at = cam?.pasteAt?.() ?? cam?.center() ?? { x: 0, y: 0 };
         const html = e.clipboardData?.getData("text/html");
         if (board.pasteFrom(text, files, at, html)) e.preventDefault();
      };
      window.addEventListener("keydown", keydown, true);
      window.addEventListener("keyup", keyup);
      window.addEventListener("blur", blur);
      document.addEventListener("beforecopy", before);
      document.addEventListener("beforecut", before);
      document.addEventListener("beforepaste", before);
      document.addEventListener("copy", copy);
      document.addEventListener("cut", copy);
      document.addEventListener("paste", paste);
      return () => {
         clearTimeout(pasteFallback);
         clearTimeout(cutFallback);
         window.removeEventListener("keydown", keydown, true);
         window.removeEventListener("keyup", keyup);
         window.removeEventListener("blur", blur);
         document.removeEventListener("beforecopy", before);
         document.removeEventListener("beforecut", before);
         document.removeEventListener("beforepaste", before);
         document.removeEventListener("copy", copy);
         document.removeEventListener("cut", copy);
         document.removeEventListener("paste", paste);
      };
   }, [board, placeAtCenter, wrap]);
}
