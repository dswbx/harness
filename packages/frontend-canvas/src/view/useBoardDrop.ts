import { registerDropZone } from "@harness/frontend-kit/prompt";
import { useReactFlow } from "@xyflow/react";
import { type DragEvent as ReactDragEvent, type RefObject, useEffect } from "react";
import type { Board } from "../board/board";
import { viewCenter } from "../board/camera";
import type { FlowEdge, FlowNode } from "../board/flow";

const hasFiles = (e: ReactDragEvent) => e.dataTransfer.types.includes("Files");

/** Files dropped on the board `wrap` become elements. Gives the HTML5 drag handlers for the wrap. */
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
   const onDragOver = (e: ReactDragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      if (!board.ui.get().fileOver) board.ui.set({ fileOver: true });
   };
   const onDragLeave = (e: ReactDragEvent) => {
      if (!wrap.current?.contains(e.relatedTarget as Node | null))
         board.ui.set({ fileOver: false });
   };
   const onDrop = (e: ReactDragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      board.ui.set({ fileOver: false });
      const files = [...e.dataTransfer.files];
      if (files.length)
         void board.addFileList(files, rf.screenToFlowPosition({ x: e.clientX, y: e.clientY }));
   };
   return { onDragOver, onDragLeave, onDrop };
}
