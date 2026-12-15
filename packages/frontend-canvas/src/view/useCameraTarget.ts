import { useReactFlow } from "@xyflow/react";
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";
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
   // The mouse's last place on screen (client px), for a paste at the mouse.
   const mouse = useRef<{ x: number; y: number } | null>(null);
   useEffect(() => {
      const move = (e: PointerEvent) => {
         mouse.current = { x: e.clientX, y: e.clientY };
      };
      const out = (e: PointerEvent) => {
         if (!e.relatedTarget) mouse.current = null;
      };
      window.addEventListener("pointermove", move, { passive: true });
      document.addEventListener("pointerout", out);
      return () => {
         window.removeEventListener("pointermove", move);
         document.removeEventListener("pointerout", out);
      };
   }, []);
   useLayoutEffect(() => {
      const rect = () => wrap.current?.getBoundingClientRect();
      const target: CameraTarget = {
         frame,
         center: () => viewCenter(rf, wrap.current),
         pasteAt: () => {
            // On the board's own surface (not a panel or toolbar over it): at the mouse.
            const m = mouse.current;
            const hit = m && document.elementFromPoint(m.x, m.y);
            const flow = hit?.closest(".react-flow");
            if (m && flow && wrap.current?.contains(flow) && !hit?.closest(".cv-ui"))
               return rf.screenToFlowPosition(m);
            // Else the middle of the part of the view no panel covers.
            const r = rect();
            if (!r) return viewCenter(rf, wrap.current);
            const free = roomRef.current?.({ w: r.width, h: r.height }) ?? {
               x: 0,
               y: 0,
               w: r.width,
               h: r.height,
            };
            return rf.screenToFlowPosition({
               x: r.left + free.x + free.w / 2,
               y: r.top + free.y + free.h / 2,
            });
         },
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
