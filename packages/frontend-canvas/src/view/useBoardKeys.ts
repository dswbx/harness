import { useReactFlow } from "@xyflow/react";
import { type RefObject, useEffect } from "react";
import type { Board } from "../board/board";
import { viewCenter } from "../board/camera";
import { FIT_MAX_ZOOM, FIT_PADDING } from "../board/chrome";
import type { FlowEdge, FlowNode } from "../board/flow";
import { hasTextSelection, type Insertable, isTyping, shortcutFor } from "../board/keys";

/**
 * Keyboard and clipboard for the board `wrap`: shortcuts, Space to pan, and the copy and paste
 * events. One effect, because a paste shortcut and the paste event share a fallback timer.
 */
export function useBoardKeys(
   board: Board,
   wrap: RefObject<HTMLDivElement | null>,
   insert: (what: Insertable) => void,
) {
   const rf = useReactFlow<FlowNode, FlowEdge>();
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
               } else if (ui.side) board.closeSide();
               // In the frame overlay a drawing tool goes first, so it does not carry over to the board.
               else if (ui.openFrame && ui.tool !== "select") board.setTool("select");
               else if (ui.openFrame) board.closeFrame();
               else if (ui.finder) board.ui.set({ finder: false });
               else if (ui.tool !== "select") board.setTool("select");
               else if (ui.depLine) board.selectDepLine(null);
               else board.select([]);
               return;
            case "tool":
               return board.setTool(sc.tool);
            case "iconPicker":
               prevent();
               return board.ui.set({ iconPicker: true });
            case "taskPicker":
               prevent();
               return board.ui.set({ taskPicker: true });
            case "insert":
               prevent();
               return insert(sc.what);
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
               const sel = ui.selection;
               if (sel.length !== 1) return;
               prevent();
               // A task card opens its task panel (ADR 0041); other elements go to edit mode.
               if (board.openTaskCard(sel[0]!)) return;
               return board.startEditing(sel[0]!);
            }
            case "zoomFit":
               prevent();
               return void rf.fitView({
                  padding: FIT_PADDING,
                  maxZoom: FIT_MAX_ZOOM,
                  duration: 200,
               });
            case "zoom100":
               prevent();
               return void rf.zoomTo(1, { duration: 200 });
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
         if (!ours(e) || hasTextSelection(window.getSelection())) return;
         const text = board.copy();
         if (!text || !e.clipboardData) return;
         e.clipboardData.setData("text/plain", text);
         e.preventDefault();
      };
      // Board elements first (our own copy), else images and files from the clipboard, at the view's center.
      const paste = (e: ClipboardEvent) => {
         if (!ours(e)) return;
         clearTimeout(pasteFallback);
         const text = e.clipboardData?.getData("text/plain");
         const files = [...(e.clipboardData?.files ?? [])];
         if (board.pasteFrom(text, files, viewCenter(rf, wrap.current))) e.preventDefault();
      };
      window.addEventListener("keydown", keydown, true);
      window.addEventListener("keyup", keyup);
      window.addEventListener("blur", blur);
      document.addEventListener("beforecopy", before);
      document.addEventListener("beforepaste", before);
      document.addEventListener("copy", copy);
      document.addEventListener("paste", paste);
      return () => {
         clearTimeout(pasteFallback);
         window.removeEventListener("keydown", keydown, true);
         window.removeEventListener("keyup", keyup);
         window.removeEventListener("blur", blur);
         document.removeEventListener("beforecopy", before);
         document.removeEventListener("beforepaste", before);
         document.removeEventListener("copy", copy);
         document.removeEventListener("paste", paste);
      };
   }, [board, rf, insert, wrap]);
}
