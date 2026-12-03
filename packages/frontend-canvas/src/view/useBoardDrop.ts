import { registerDropZone } from "@harness/frontend-kit/prompt";
import { useReactFlow } from "@xyflow/react";
import { type DragEvent as ReactDragEvent, type RefObject, useEffect } from "react";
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
 * HTML5 drag handlers for the wrap.
 */
export function useBoardDrop(board: Board, wrap: RefObject<HTMLDivElement | null>) {
   const rf = useReactFlow<FlowNode, FlowEdge>();
   // Tauri delivers dropped files to the window as paths (a drop zone, so a drop over the board is
   // not taken by the Master Chat's prompt box); a browser sends an HTML5 drop with bytes.
   useEffect(
      () =>
         registerDropZone({
            el: () => wrap.current,
            over: (on) => {
               if (board.ui.get().fileOver !== on) board.ui.set({ fileOver: on });
            },
            drop: (paths, point) =>
               void board.addFiles(
                  paths.map((path) => ({ type: "path", path })),
                  point ? rf.screenToFlowPosition(point) : viewCenter(rf, wrap.current),
               ),
         }),
      [board, rf, wrap],
   );
   /** Text dropped into something the user types in (an edited text, a note, the Finder), or while an element is being
    * edited, is the browser's: it inserts the text there. */
   const boardTakesText = (e: ReactDragEvent) =>
      hasText(e) && !board.ui.get().editing && !isTyping(e.target);
   const onDragOver = (e: ReactDragEvent) => {
      if (hasFiles(e)) {
         e.preventDefault();
         e.dataTransfer.dropEffect = "copy";
         if (!board.ui.get().fileOver) board.ui.set({ fileOver: true });
      } else if (boardTakesText(e)) {
         // The data is readable only on drop: whether it is a link is checked then.
         e.preventDefault();
         e.dataTransfer.dropEffect = "copy";
      }
   };
   const onDragLeave = (e: ReactDragEvent) => {
      if (!wrap.current?.contains(e.relatedTarget as Node | null))
         board.ui.set({ fileOver: false });
   };
   const onDrop = (e: ReactDragEvent) => {
      const at = () => rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      if (hasFiles(e)) {
         e.preventDefault();
         board.ui.set({ fileOver: false });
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
