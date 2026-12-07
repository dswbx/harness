import { useReactFlow, type Viewport } from "@xyflow/react";
import { useCallback, useMemo } from "react";
import { type Board, round } from "../board/board";
import { cameraStore } from "../board/camera";
import { FIT_PADDING } from "../board/chrome";
import type { FlowEdge, FlowNode } from "../board/flow";

/** Camera: where the user last looked in this Session, else fit the elements. Saved on each move. */
export function useBoardCamera(board: Board, sessionId: string) {
   const rf = useReactFlow<FlowNode, FlowEdge>();
   const camera = useMemo(() => cameraStore(sessionId), [sessionId]);
   const initial = useMemo(() => camera.get(), [camera]);
   // Stable: React Flow takes a changed handler as an option update.
   const onInit = useCallback(() => {
      if (!initial && board.doc().elements.length)
         void rf.fitView({ padding: FIT_PADDING, maxZoom: 1 });
   }, [initial, board, rf]);
   const onMoveEnd = useCallback(
      (_: unknown, v: Viewport) => camera.set({ x: round(v.x), y: round(v.y), zoom: v.zoom }),
      [camera],
   );
   return { initial, onInit, onMoveEnd };
}
