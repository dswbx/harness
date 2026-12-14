import { cn } from "@harness/ui";
import { useReactFlow } from "@xyflow/react";
import {
   type MouseEvent as ReactMouseEvent,
   type PointerEvent as ReactPointerEvent,
   type RefObject,
   useEffect,
   useState,
} from "react";
import { type Board, newGestureKey, round, swallowNextClick } from "../board/board";
import { activeSnap } from "../board/boardOptions";
import type { FlowEdge, FlowNode } from "../board/flow";
import { isTyping } from "../board/keys";
import { snapPoint, snapV } from "../board/snap";
import { isPlaceTool, PLACE_TOOLS, type Tool } from "../board/uiState";
import { facingOfDrag } from "../doc/brace";
import { captureOps, FRAME_SIZE, makeFrame } from "../doc/frames";
import {
   arrowBounds,
   arrowGeo,
   constrainSquare,
   type Fold,
   hitTest,
   lockAxis,
   type Pt,
   snapAngle,
} from "../doc/geometry";
import { STROKE, type StyleDefaults } from "../doc/look";
import {
   BRACE_SIZE,
   BRACE_THIN,
   DEFAULT_SIZE,
   makeArrow,
   makeBrace,
   makeShape,
   type ShapeType,
} from "../doc/make";
import { applyOps } from "../doc/ops";
import type { ArrowEnd, CanvasElement } from "../doc/schema";

/** Tools that draw on a drag (or click) instead of selecting. */
const GESTURE_TOOLS = new Set<Tool>([
   "rect",
   "ellipse",
   "text",
   "arrow",
   "line",
   "area",
   "comment",
   "brace",
   "frame",
   ...PLACE_TOOLS,
]);
/** The board's fold: arrows drawn here never bind to members of collapsed frames. */
const BOARD_FOLD: Fold = { open: null };
/** An area for a side chat smaller than this (canvas px, each side) is a click: pins to a point or element. */
const AREA_MIN = 8;
/** Under this many screen px a press is a click, not a drag. */
const DRAG_MIN = 4;

/** A drawing gesture (screen px), or a dependency drag (`dep`) from the handle of card `from`. */
type Gesture = {
   tool: Tool | "dep";
   from?: string;
   sx: number;
   sy: number;
   cx: number;
   cy: number;
};

/** Puts a new element on the board (undo step `key`), back to the select tool, and selects it. */
function create(board: Board, el: CanvasElement, key: string) {
   board.apply([{ op: "create", element: el }], { undoKey: key });
   board.ui.set({ tool: "select" });
   board.select([el.id]);
}

/** The task card a dependency drag from card `from` points at (canvas point `p`), or null. */
export const depTargetAt = (board: Board, from: string, p: Pt) =>
   board.depTarget(from, hitTest(board.doc(), p, new Set([from]), board.sizes));

/**
 * The drop of a dependency drag from card `from` at canvas point `p` (ADR 0041): on another task
 * card, its task waits on the task of `from` (`follow_up` with Alt held, else `blocks`; an existing
 * dependency changes its kind). On a loop target, the empty board or the card itself: nothing.
 */
export function dropDep(board: Board, from: string, p: Pt, alt: boolean): Promise<boolean> {
   const t = depTargetAt(board, from, p);
   if (!t || t.loop) return Promise.resolve(false);
   return board.linkCards(from, t.id, alt ? "follow_up" : "blocks");
}

/**
 * The end of an arrow or line drawn from `a` to `b` (canvas px). An arrow binds its ends to the
 * elements under them. An arrow from one task card to another makes a dependency instead (no arrow,
 * ADR 0041), unless Alt is held at release.
 */
export function finishArrow(
   board: Board,
   a: Pt,
   b: Pt,
   opts: {
      line: boolean;
      alt: boolean;
      style: StyleDefaults;
      key: string;
      fold?: Fold;
      /** Where the ends stay when loose (on the grid): hit tests and bindings use `a` and `b`. */
      snapped?: { a: Pt; b: Pt };
   },
) {
   const doc = board.doc();
   const fold = opts.fold ?? BOARD_FOLD;
   // Lines never bind: no hit test, both ends are points.
   const fromHit = opts.line ? null : hitTest(doc, a, undefined, board.sizes, fold);
   const toHit = opts.line
      ? null
      : hitTest(doc, b, fromHit ? new Set([fromHit]) : undefined, board.sizes, fold);
   if (fromHit && toHit && !opts.alt && board.depTarget(fromHit, toHit)) {
      board.ui.set({ tool: "select" });
      void board.linkCards(fromHit, toHit, "blocks");
      return;
   }
   const endOf = (hit: string | null, p: Pt): ArrowEnd =>
      hit ? { element: hit } : { x: round(p.x), y: round(p.y) };
   const arrow = makeArrow(
      endOf(fromHit, opts.snapped?.a ?? a),
      endOf(toHit, opts.snapped?.b ?? b),
      opts.style,
   );
   if (opts.line) arrow.heads = "none";
   Object.assign(
      arrow,
      arrowBounds(arrowGeo(doc, arrow, STROKE[opts.style.strokeWidth], board.sizes)),
   );
   create(board, arrow, opts.key);
}

/**
 * The end of a drawing gesture (screen px) with Shift: a rectangle becomes a square, an ellipse a
 * circle, an arrow or line snaps to 15° steps, a brace spans only vertically or horizontally.
 * Screen scale is uniform, so this equals the canvas.
 */
export function constrainGesture(g: Omit<Gesture, "from">, shift: boolean): Pt {
   return constrainEnd(g.tool, { x: g.sx, y: g.sy }, { x: g.cx, y: g.cy }, shift);
}

/** `constrainGesture` on points (`a` the start, `b` the end), in any uniform scale. */
export function constrainEnd(tool: Gesture["tool"], a: Pt, b: Pt, shift: boolean): Pt {
   if (!shift) return b;
   if (tool === "brace") return lockAxis(a, b);
   if (tool === "rect" || tool === "ellipse") return constrainSquare(a, b);
   if (tool === "arrow" || tool === "line") return snapAngle(a, b);
   return b;
}

/**
 * The end `b` of a drawing gesture put on the grid `grid` (null: free), from the start `a` that is
 * already on it, keeping what Shift constrains: a square stays square (its side on the grid), a
 * brace stays on its axis, an arrow stays on its 15° step (an end that cannot be snapped without
 * leaving it stays where it is).
 */
export function snapEnd(tool: Gesture["tool"], a: Pt, b: Pt, shift: boolean, grid: number | null) {
   const c = constrainEnd(tool, a, b, shift);
   if (!grid) return c;
   if (!shift) return snapPoint(c, grid);
   if (tool === "rect" || tool === "ellipse") {
      const dx = c.x - a.x;
      const dy = c.y - a.y;
      const side = snapV(Math.abs(dx), grid);
      return { x: a.x + (dx < 0 ? -side : side), y: a.y + (dy < 0 ? -side : side) };
   }
   if (tool === "arrow" || tool === "line") {
      const on = snapPoint(c, grid);
      const kept = snapAngle(a, on);
      return Math.abs(kept.x - on.x) < 1e-6 && Math.abs(kept.y - on.y) < 1e-6 ? on : c;
   }
   return snapPoint(c, grid);
}

/**
 * Pointer input on the board `wrap`: drawing with the shape, arrow and area tools, a double-click
 * that makes a text or starts a side chat, and leaving edit mode on a press elsewhere. Gives the
 * handlers for the wrap, the cursor, and the gesture to preview (null under a drag).
 *
 * The frame overlay uses it too, with `fold` `{ open: frameId }`: arrows bind only to that frame's
 * members, and new elements (frames too) go in the frame (`Board.apply`).
 */
export function useBoardGestures(
   board: Board,
   wrap: RefObject<HTMLDivElement | null>,
   tool: Tool,
   space: boolean,
   fold: Fold = BOARD_FOLD,
) {
   const draws = GESTURE_TOOLS.has(tool);
   const rf = useReactFlow<FlowNode, FlowEdge>();
   const [gesture, setGesture] = useState<Gesture | null>(null);

   const toFlowPt = (x: number, y: number) => rf.screenToFlowPosition({ x, y });

   const finishGesture = (g: Gesture, alt: boolean) => {
      const style = board.ui.get().style;
      const key = newGestureKey("create");
      const dragged = Math.hypot(g.cx - g.sx, g.cy - g.sy) > DRAG_MIN;
      const a = toFlowPt(g.sx, g.sy);
      const shift = board.ui.get().shift;
      const end = constrainGesture(g, shift);
      const b = toFlowPt(end.x, end.y);
      // The "Snap to grid" option: a dragged box or arrow has its corners on the grid, a click
      // puts the element's corner (or center) on it. Shift constraints hold from the snapped
      // start, and hit tests use the raw points.
      const grid = activeSnap();
      const pa = dragged ? snapPoint(a, grid) : a;
      const pb = dragged ? snapEnd(g.tool, pa, toFlowPt(g.cx, g.cy), shift, grid) : b;
      const box = {
         x: round(Math.min(pa.x, pb.x)),
         y: round(Math.min(pa.y, pb.y)),
         w: Math.round(Math.abs(pb.x - pa.x)),
         h: Math.round(Math.abs(pb.y - pa.y)),
      };
      if (g.tool !== "dep" && isPlaceTool(g.tool))
         return board.placeAt(g.tool, snapPoint(a, grid), dragged ? box : undefined);
      // The side chat and comment tools: an area, else (a click) the element or the point.
      if (g.tool === "area" || g.tool === "comment") {
         const start = g.tool === "area" ? board.startSideChat : board.startComment;
         board.ui.set({ tool: "select" });
         if (dragged && box.w >= AREA_MIN && box.h >= AREA_MIN) return start({ area: box });
         // A click: on the element under the pointer, else on the point (as ⌘ + double-click).
         const hit = hitTest(board.doc(), a, undefined, board.sizes, fold);
         board.select([]);
         return start(hit ? { element: hit } : { x: round(a.x), y: round(a.y) });
      }
      if (g.tool === "arrow" || g.tool === "line") {
         board.ui.set({ hoverTarget: null });
         if (!dragged) return;
         return finishArrow(board, a, b, {
            line: g.tool === "line",
            alt,
            style,
            key,
            fold,
            snapped: { a: pa, b: pb },
         });
      }
      if (g.tool === "frame") {
         const [fw, fh] = FRAME_SIZE;
         const frame = makeFrame(
            dragged && box.w >= 40 && box.h >= 40
               ? box
               : {
                    x: round(snapV(a.x - fw / 2, grid)),
                    y: round(snapV(a.y - fh / 2, grid)),
                    w: fw,
                    h: fh,
                 },
         );
         // Placed first (in a frame, or in the open subcanvas): the new frame takes what lies wholly
         // inside it with the same parent, in the same undo step.
         const create = board.place([{ op: "create", element: frame }]);
         const capture = captureOps(applyOps(board.doc(), create).doc, frame.id);
         board.apply([...create, ...capture], { undoKey: key });
         board.ui.set({ tool: "select" });
         return board.select([frame.id]);
      }
      if (g.tool === "brace") {
         if (!dragged) {
            const [bw, bh] = BRACE_SIZE;
            return create(
               board,
               makeBrace(
                  { x: snapV(a.x - bw / 2, grid), y: snapV(a.y - bh / 2, grid), w: bw, h: bh },
                  style,
               ),
               key,
            );
         }
         // A locked span (Shift) has no thickness: give it one, centered on the line.
         const flatX = box.w === 0;
         const flatY = box.h === 0;
         const spot = {
            x: flatX ? round(pa.x - BRACE_THIN / 2) : box.x,
            y: flatY ? round(pa.y - BRACE_THIN / 2) : box.y,
            w: flatX ? BRACE_THIN : Math.max(box.w, 8),
            h: flatY ? BRACE_THIN : Math.max(box.h, 8),
         };
         return create(board, makeBrace(spot, style, { facing: facingOfDrag(pa, pb) }), key);
      }
      const type = g.tool as ShapeType;
      if (type === "text") {
         const w = dragged && box.w > 24 ? box.w : 0;
         const el = makeShape(
            "text",
            { x: round(snapV(a.x, grid)), y: round(snapV(a.y - 16, grid)), w, h: 0 },
            style,
         );
         create(board, el, key);
         return board.startEditing(el.id, { key, created: true });
      }
      const [dw, dh] = DEFAULT_SIZE[type];
      const el = dragged
         ? makeShape(type, { ...box, w: Math.max(box.w, 16), h: Math.max(box.h, 16) }, style)
         : makeShape(
              type,
              {
                 x: round(snapV(a.x - dw / 2, grid)),
                 y: round(snapV(a.y - dh / 2, grid)),
                 w: dw,
                 h: dh,
              },
              style,
           );
      create(board, el, key);
   };

   /** A dependency drag from the connect handle of task card `from` (ADR 0041). */
   const startDep = (e: ReactPointerEvent, from: string) => {
      e.nativeEvent.stopPropagation();
      e.preventDefault();
      board.selectDepLine(null);
      const g: Gesture = {
         tool: "dep",
         from,
         sx: e.clientX,
         sy: e.clientY,
         cx: e.clientX,
         cy: e.clientY,
      };
      setGesture(g);
      const move = (ev: PointerEvent) => {
         g.cx = ev.clientX;
         g.cy = ev.clientY;
         const t = depTargetAt(board, from, toFlowPt(ev.clientX, ev.clientY));
         const cur = board.ui.get().depTarget;
         if (t?.id !== cur?.id || t?.loop !== cur?.loop) board.ui.set({ depTarget: t });
         setGesture({ ...g });
      };
      const stop = () => {
         window.removeEventListener("pointermove", move);
         window.removeEventListener("pointerup", up);
         window.removeEventListener("pointercancel", stop);
         setGesture(null);
         board.ui.set({ depTarget: null });
      };
      const up = (ev: PointerEvent) => {
         stop();
         swallowNextClick();
         void dropDep(board, from, toFlowPt(ev.clientX, ev.clientY), ev.altKey);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      // A cancelled pointer (the system took it) ends the drag without a Dependency.
      window.addEventListener("pointercancel", stop);
   };

   const inBoard = (t: EventTarget | null) =>
      t instanceof Node && !!wrap.current?.contains(t) && !(t as Element).closest?.(".cv-ui");

   const onPointerDownCapture = (e: ReactPointerEvent) => {
      // Keys go to the board once the user works in it.
      // Not for a press in a portal (a popover of the toolbar or style panel): React bubbles it here,
      // and taking the focus would close the popover before its click lands.
      const root = wrap.current;
      const inRoot = e.target instanceof Node && !!root?.contains(e.target);
      if (root && inRoot && !root.contains(document.activeElement))
         root.focus({ preventScroll: true });
      const handle = (e.target as Element).closest?.("[data-dep-from]");
      if (handle && tool === "select" && e.button === 0 && !space)
         return startDep(e, handle.getAttribute("data-dep-from")!);
      if (!draws || e.button !== 0 || space || !inBoard(e.target)) return;
      e.nativeEvent.stopPropagation();
      e.preventDefault();
      const g: Gesture = { tool, sx: e.clientX, sy: e.clientY, cx: e.clientX, cy: e.clientY };
      setGesture(g);
      const move = (ev: PointerEvent) => {
         g.cx = ev.clientX;
         g.cy = ev.clientY;
         // Shift as the pointer reports it, in case the key went down outside the window.
         if (ev.shiftKey !== board.ui.get().shift) board.ui.set({ shift: ev.shiftKey });
         if (g.tool === "arrow")
            board.ui.set({
               hoverTarget: hitTest(
                  board.doc(),
                  toFlowPt(ev.clientX, ev.clientY),
                  undefined,
                  board.sizes,
                  fold,
               ),
            });
         setGesture({ ...g });
      };
      const stop = () => {
         window.removeEventListener("pointermove", move);
         window.removeEventListener("pointerup", up);
         window.removeEventListener("pointercancel", cancel);
         setGesture(null);
      };
      const up = (ev: PointerEvent) => {
         stop();
         swallowNextClick();
         finishGesture(g, ev.altKey);
      };
      // A cancelled pointer (the system took it) ends the drag without drawing.
      const cancel = () => {
         stop();
         if (g.tool === "arrow") board.ui.set({ hoverTarget: null });
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
   };
   const onMouseDownCapture = (e: ReactMouseEvent) => {
      if (e.button !== 0) return;
      // d3-zoom listens to mousedown: stop it too, so the pane does not pan or start a marquee.
      if (draws && !space && inBoard(e.target)) e.nativeEvent.stopPropagation();
      // A press on the empty board starts no text selection: a marquee dragged over the Master Chat
      // or a side chat selects elements, not their text. Like a click: a selection made before goes,
      // and the focus moves to the board (the default action, prevented here, did both).
      const target = e.target as Element;
      // A press on an element: a text selection made before (e.g. in the chat) goes, so ⌘C copies the element.
      if (target.closest?.(".react-flow__node") && !isTyping(target))
         window.getSelection()?.removeAllRanges();
      if (target.classList?.contains("react-flow__pane")) {
         e.preventDefault();
         window.getSelection()?.removeAllRanges();
         wrap.current?.focus({ preventScroll: true });
      }
   };

   // Like tldraw: a double-click on empty canvas makes a text. Cmd + double-click starts a side chat,
   // pinned to the element under the pointer, else to the point.
   const onDoubleClick = (e: ReactMouseEvent) => {
      if (tool !== "select") return;
      if (e.metaKey || e.ctrlKey) {
         if (!inBoard(e.target)) return;
         const p = toFlowPt(e.clientX, e.clientY);
         const hit = hitTest(board.doc(), p, undefined, board.sizes, fold);
         board.select([]);
         return board.startSideChat(hit ? { element: hit } : { x: round(p.x), y: round(p.y) });
      }
      if (!(e.target as HTMLElement).classList.contains("react-flow__pane")) return;
      const p = toFlowPt(e.clientX, e.clientY);
      const grid = activeSnap();
      const key = newGestureKey("create");
      const el = makeShape(
         "text",
         { x: round(snapV(p.x, grid)), y: round(snapV(p.y - 16, grid)), w: 0, h: 0 },
         board.ui.get().style,
      );
      create(board, el, key);
      board.startEditing(el.id, { key, created: true });
   };

   // A press outside the element in edit mode leaves edit mode.
   useEffect(() => {
      const down = (e: PointerEvent) => {
         const id = board.ui.get().editing?.id;
         if (!id) return;
         const t = e.target as Element;
         const sel = CSS.escape(id);
         if (t.closest?.(`[data-id="${sel}"], [data-element="${sel}"], .cv-ui`)) return;
         board.stopEditing();
      };
      window.addEventListener("pointerdown", down, true);
      return () => window.removeEventListener("pointerdown", down, true);
   }, [board]);

   const cursor = space || tool === "hand" ? "grab" : draws ? "crosshair" : undefined;
   const preview =
      gesture && Math.hypot(gesture.cx - gesture.sx, gesture.cy - gesture.sy) > DRAG_MIN
         ? gesture
         : null;

   return { onPointerDownCapture, onMouseDownCapture, onDoubleClick, cursor, preview };
}

/** The outline of the shape, arrow or area being drawn (screen px; `ox`, `oy`: the board's top left). */
export function GesturePreview({
   g: raw,
   ox,
   oy,
   shift,
}: {
   g: Gesture;
   ox: number;
   oy: number;
   shift: boolean;
}) {
   const end = constrainGesture(raw, shift);
   const g = { ...raw, cx: end.x, cy: end.y };
   const x = Math.min(g.sx, g.cx) - ox;
   const y = Math.min(g.sy, g.cy) - oy;
   const w = Math.abs(g.cx - g.sx);
   const h = Math.abs(g.cy - g.sy);
   if (g.tool === "arrow" || g.tool === "line" || g.tool === "dep")
      return (
         <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden>
            <line
               x1={g.sx - ox}
               y1={g.sy - oy}
               x2={g.cx - ox}
               y2={g.cy - oy}
               stroke="var(--cv-sel)"
               strokeWidth={2}
               strokeDasharray="6 4"
            />
         </svg>
      );
   if (g.tool === "area" || g.tool === "comment")
      return (
         <div
            className={cn(
               "pointer-events-none absolute rounded-md border-[1.5px] border-dashed",
               g.tool === "area"
                  ? "border-amber-400/80 bg-amber-400/5"
                  : "border-foreground/60 bg-foreground/5",
            )}
            style={{ left: x, top: y, width: w, height: h }}
         />
      );
   return (
      <div
         className={`pointer-events-none absolute border border-[var(--cv-sel)] ${g.tool === "ellipse" ? "rounded-[50%]" : "rounded-md"}`}
         style={{ left: x, top: y, width: w, height: h }}
      />
   );
}
