import { useReactFlow, useViewportStore, type Viewport } from "@xyflow/react";
import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { type Board, round } from "../board/board";
import { boardOptionsStore } from "../board/boardOptions";
import { type Camera, cameraStore, fromFrameCamera, toFrameCamera } from "../board/camera";
import { FIT_PADDING } from "../board/chrome";
import type { FlowEdge, FlowNode } from "../board/flow";
import { SUBCANVAS_PAD, subcanvasBounds } from "../doc/frames";
import { touches } from "../doc/geometry";

type Origin = { id: string; x: number; y: number };

/**
 * Camera: where the user last looked in this Session, else fit the elements. Saved on each move.
 * With `frame`, the camera of that open subcanvas: saved relative to the frame's origin
 * (`toFrameCamera`), else fit to its members (an empty one: its origin near the top left). The
 * frame moved (the card dragged, the Agent, an undo): the view moves with it.
 */
export function useBoardCamera(board: Board, sessionId: string, frame: Origin | null = null) {
   const rf = useReactFlow<FlowNode, FlowEdge>();
   const frameId = frame?.id ?? null;
   const store = useMemo(() => cameraStore(sessionId, frameId), [sessionId, frameId]);
   // The frame's origin as the view last saw it.
   const origin = useRef(frame ? { x: frame.x, y: frame.y } : null);
   const saved = useMemo(() => store.get(), [store]);
   // Placed once, when the camera mounts (`origin` is the frame then).
   const initial = useMemo((): Camera | null => {
      const o = origin.current;
      if (!o) return saved;
      if (saved) return fromFrameCamera(saved, o);
      return { x: SUBCANVAS_PAD - o.x, y: SUBCANVAS_PAD - o.y, zoom: 1 };
   }, [saved]);
   // Stable: React Flow takes a changed handler as an option update.
   // The flow's size, read when it inits (a ref keeps `onInit` stable).
   const size = useRef({ width: 0, height: 0 });
   size.current.width = useViewportStore((s) => s.width);
   size.current.height = useViewportStore((s) => s.height);
   const onInit = useCallback(() => {
      const doc = board.doc();
      const members = frameId ? subcanvasBounds(doc, frameId) : null;
      // A subcanvas's saved view that shows none of its members (they moved since: turned back
      // into a frame and again into a subcanvas, the frame resized from its left): fit again.
      const { width, height } = size.current;
      const v = rf.getViewport();
      const lost =
         !!saved &&
         !!members &&
         width > 0 &&
         !touches(members, {
            x: -v.x / v.zoom,
            y: -v.y / v.zoom,
            w: width / v.zoom,
            h: height / v.zoom,
         });
      const hasElements = frameId ? !!members : doc.elements.length > 0;
      // "On open: Fit all" fits every time; else the saved view comes back.
      const fit = lost || (hasElements && (!saved || boardOptionsStore.get().onOpen === "fit"));
      // Elements to show when a subcanvas opens (the Finder).
      const focus = frameId ? board.takeOpenFocus(frameId) : [];
      // A frame later: the subcanvas's camera is registered (`useCameraTarget`) by then.
      const show = () => {
         if (focus.length) requestAnimationFrame(() => board.reveal(focus));
      };
      if (fit) void rf.fitView({ padding: FIT_PADDING, maxZoom: 1 }).then(show);
      else show();
   }, [saved, frameId, board, rf]);
   const onMoveEnd = useCallback(
      (_: unknown, v: Viewport) => {
         const cam = { x: round(v.x), y: round(v.y), zoom: v.zoom };
         const o = origin.current;
         store.set(o ? roundCam(toFrameCamera(cam, o)) : cam);
      },
      [store],
   );
   const fx = frame?.x;
   const fy = frame?.y;
   useLayoutEffect(() => {
      const o = origin.current;
      if (!o || fx === undefined || fy === undefined || (o.x === fx && o.y === fy)) return;
      origin.current = { x: fx, y: fy };
      const v = rf.getViewport();
      void rf.setViewport({
         x: v.x - (fx - o.x) * v.zoom,
         y: v.y - (fy - o.y) * v.zoom,
         zoom: v.zoom,
      });
   }, [fx, fy, rf]);
   return { initial, onInit, onMoveEnd };
}

const roundCam = (c: Camera): Camera => ({ x: round(c.x), y: round(c.y), zoom: c.zoom });
