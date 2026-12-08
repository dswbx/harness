import { useReactFlow } from "@xyflow/react";
import { type RefObject, useLayoutEffect, useRef } from "react";
import type { Board } from "../board/board";
import { type CameraTarget, panToShow, viewCenter } from "../board/camera";
import { FIT_MAX_ZOOM, FIT_PADDING } from "../board/chrome";
import type { FlowEdge, FlowNode } from "../board/flow";
import { liveBox } from "../doc/geometry";

/** Screen px kept between a revealed element and the edge of the view. */
const REVEAL_PAD = 48;

type Room = { x: number; y: number; w: number; h: number };

/**
 * Registers the camera of the React Flow in reach and its element `wrap` with the board
 * (`Board.pushCamera`), while mounted: the board's (`frame` null) or subcanvas `frame`'s. `room`
 * gives the part of the view a reveal centers in (default: all of it), from the view's size.
 */
export function useCameraTarget(
   board: Board,
   wrap: RefObject<HTMLElement | null>,
   frame: string | null,
   room?: (size: { w: number; h: number }) => Room,
) {
   const rf = useReactFlow<FlowNode, FlowEdge>();
   const roomRef = useRef(room);
   roomRef.current = room;
   useLayoutEffect(() => {
      const rect = () => wrap.current?.getBoundingClientRect();
      const target: CameraTarget = {
         frame,
         center: () => viewCenter(rf, wrap.current),
         visible: () => {
            const r = rect();
            if (!r) return { x: 0, y: 0, w: 0, h: 0 };
            const a = rf.screenToFlowPosition({ x: r.left, y: r.top });
            const b = rf.screenToFlowPosition({ x: r.right, y: r.bottom });
            return { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
         },
         fit: () => void rf.fitView({ padding: FIT_PADDING, maxZoom: FIT_MAX_ZOOM, duration: 200 }),
         zoom100: () => void rf.zoomTo(1, { duration: 200 }),
         reveal: (ids) => {
            const r = rect();
            if (!r) return;
            const boxes = ids.flatMap((id) => {
               const el = board.find(id);
               return el ? [liveBox(el, board.sizes)] : [];
            });
            const size = { w: r.width, h: r.height };
            const free = roomRef.current?.(size) ?? { x: 0, y: 0, ...size };
            const cam = panToShow(rf.getViewport(), boxes, free, REVEAL_PAD);
            if (cam) void rf.setViewport(cam, { duration: 300 });
         },
      };
      return board.pushCamera(target);
   }, [board, rf, wrap, frame]);
}
