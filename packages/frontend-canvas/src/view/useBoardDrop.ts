import { registerDropZone } from "@harness/frontend-kit/prompt";
import { useReactFlow } from "@xyflow/react";
import { type DragEvent as ReactDragEvent, type RefObject, useEffect, useRef } from "react";
import type { Board } from "../board/board";
import { viewCenter } from "../board/camera";
import type { FlowEdge, FlowNode } from "../board/flow";
import { isTyping } from "../board/keys";
import { webUrls } from "../doc/link";

const hasFiles = (e: ReactDragEvent) => e.dataTransfer.types.includes("Files");
/** A link (or text that may be one) dragged from a browser or another app. */
const hasText = (e: ReactDragEvent) =>
   e.dataTransfer.types.includes("text/uri-list") || e.dataTransfer.types.includes("text/plain");

/**
 * Files dropped on the board `wrap` become elements, and dropped web links link elements. Gives the
 * HTML5 drag handlers for the wrap. The board's own `wrap` (no `frame`) takes no drop while a
 * subcanvas is open: that one's `wrap` takes them, and the board around it is covered.
 */
export function useBoardDrop(
   board: Board,
   wrap: RefObject<HTMLDivElement | null>,
   opts: {
      /** Sets whether files are dragged over `wrap`; by default the board's `fileOver`. */
      setOver?: (on: boolean) => void;
      /** The subcanvas `wrap` shows (default: the board). */
      frame?: string | null;
   } = {},
) {
   const { setOver, frame = null } = opts;
   const rf = useReactFlow<FlowNode, FlowEdge>();
   /** Whether `wrap` is the space on screen (not the board under an open subcanvas). */
   const live = () => (board.ui.get().openFrame ?? null) === frame;
   const over = (on: boolean) => {
      if (setOver) setOver(on);
      else if (board.ui.get().fileOver !== on) board.ui.set({ fileOver: on });
   };
   // The drop zone keeps the latest `over` (it is registered once).
   const overRef = useRef(over);
   overRef.current = over;
   const liveRef = useRef(live);
   liveRef.current = live;
   // Tauri delivers dropped files to the window as paths (a drop zone, so a drop over the board is
   // not taken by the Master Chat's prompt box); a browser sends an HTML5 drop with bytes.
   useEffect(
      () =>
         registerDropZone({
            el: () => wrap.current,
            over: (on) => overRef.current(on && liveRef.current()),
            drop: (paths, point) => {
               if (!liveRef.current()) return;
               void board.addFiles(
                  paths.map((path) => ({ type: "path", path })),
                  point ? rf.screenToFlowPosition(point) : viewCenter(rf, wrap.current),
               );
            },
         }),
      [board, rf, wrap],
   );
   /** Text dropped into something the user types in (an edited text, a note, the Finder), or while an element is being
    * edited, is the browser's: it inserts the text there. */
   const boardTakesText = (e: ReactDragEvent) =>
      hasText(e) && !board.ui.get().editing && !isTyping(e.target);
   /** Covered by an open subcanvas: a drop here does nothing (and does not open the file). */
   const blocked = (e: ReactDragEvent) => {
      if (live()) return false;
      if (hasFiles(e) || boardTakesText(e)) {
         e.preventDefault();
         e.dataTransfer.dropEffect = "none";
      }
      return true;
   };
   const onDragOver = (e: ReactDragEvent) => {
      if (blocked(e)) return;
      if (hasFiles(e)) {
         e.preventDefault();
         e.dataTransfer.dropEffect = "copy";
         over(true);
      } else if (boardTakesText(e)) {
         // The data is readable only on drop: whether it is a link is checked then.
         e.preventDefault();
         e.dataTransfer.dropEffect = "copy";
      }
   };
   const onDragLeave = (e: ReactDragEvent) => {
      // Into the frame overlay (drawn inside the board) counts as leaving the board.
      const into = e.relatedTarget as Element | null;
      const el = wrap.current;
      const stays =
         !!into &&
         !!el?.contains(into) &&
         (into.closest?.(".cv-frame-overlay") ?? null) === el.closest(".cv-frame-overlay");
      if (!stays) over(false);
   };
   const onDrop = (e: ReactDragEvent) => {
      if (blocked(e)) return;
      const at = () => rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      if (hasFiles(e)) {
         e.preventDefault();
         over(false);
         const files = [...e.dataTransfer.files];
         if (files.length) void board.addFileList(files, at());
         return;
      }
      if (!boardTakesText(e)) return;
      e.preventDefault();
      const urls = webUrls(
         e.dataTransfer.getData("text/uri-list"),
         e.dataTransfer.getData("text/plain"),
      );
      if (urls.length) board.addLinks(urls, at());
   };
   return { onDragOver, onDragLeave, onDrop };
}
