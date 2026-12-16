import { EdgeLabelRenderer, type EdgeProps, useReactFlow } from "@xyflow/react";
import { type PointerEvent as ReactPointerEvent, useMemo, useSyncExternalStore } from "react";
import { type Board, newGestureKey, swallowNextClick, useBoard } from "../board/board";
import { useFold } from "../board/fold";
import { useUi } from "../board/uiState";
import {
   type ArrowGeo,
   arrowGeo,
   bendFromHandle,
   endAnchor,
   type Fold,
   hitTest,
   isLine,
   lockAxis,
   snapAngle,
} from "../doc/geometry";
import { FONT, STROKE, strokeColor, styleOf } from "../doc/look";
import { runsOf } from "../doc/runs";
import { type ArrowElement, isArrow, isBound } from "../doc/schema";
import { EditableText } from "./EditableText";

/** Under this many screen px a press on the line is a click (select), not a move. */
const DRAG_MIN = 4;

/**
 * An arrow. Its line comes from the document (`geometry.ts`), not from React Flow's handles. When
 * it is the only selection it shows three handles: drag an end to move it (drop it on an element
 * to bind it), drag the middle to bend it (a step line: to move its middle segment).
 */
export function ArrowEdge({ id, selected }: EdgeProps) {
   const board = useBoard();
   const measureTick = useUi(board.ui, (s) => s.measureTick);
   const editing = useUi(board.ui, (s) => s.editing?.id === id);
   const single = useUi(board.ui, (s) => s.selection.length === 1);
   const rf = useReactFlow();
   const fold = useFold();
   const line = useArrowLine(board, id, fold, measureTick);
   if (!line) return null;
   const { arrow, geo, sw, color } = line;
   const st = styleOf(arrow);

   const dragHandle = (which: "from" | "to" | "mid") => (e: ReactPointerEvent) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      const key = newGestureKey("arrow");
      const other = arrow[which === "from" ? "to" : "from"];
      const exclude = new Set([id, ...(isBound(other) ? [other.element] : [])]);
      // Lines (`heads: "none"`) never bind, so their ends skip the hit test and the drop-target
      // highlight. An arrow switched to no heads is a line from then on: ends already bound stay
      // bound until moved, but a moved end only ever becomes a point.
      const binds = !isLine(arrow);
      const anchor = endAnchor(board.doc(), other, board.sizes, fold);
      const toFlow = (ev: PointerEvent) =>
         rf.screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
      const move = (ev: PointerEvent) => {
         const p = toFlow(ev);
         if (which === "mid") {
            const bend = bendFromHandle(geo, p);
            const cur = board.find(id);
            if (cur && isArrow(cur) && cur.bend !== bend)
               board.apply([{ op: "update", id, patch: { bend } }], { undoKey: key });
            return;
         }
         const hit = binds ? hitTest(board.doc(), p, exclude, board.sizes, fold) : null;
         board.ui.set({ hoverTarget: hit });
         // Shift: 15° steps relative to the other end (unless the end is about to bind).
         const q = board.ui.get().shift && !hit ? snapAngle(anchor, p) : p;
         board.apply([{ op: "connect", id, end: which, target: { x: q.x, y: q.y } }], {
            undoKey: key,
         });
      };
      const stop = () => {
         window.removeEventListener("pointermove", move);
         window.removeEventListener("pointerup", up);
         window.removeEventListener("pointercancel", stop);
         board.ui.set({ hoverTarget: null });
      };
      const up = (ev: PointerEvent) => {
         stop();
         swallowNextClick();
         if (which === "mid") return;
         const hit = binds ? hitTest(board.doc(), toFlow(ev), exclude, board.sizes, fold) : null;
         if (hit)
            board.apply([{ op: "connect", id, end: which, target: { element: hit } }], {
               undoKey: key,
            });
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      // A cancelled pointer (the system took it) ends the drag where it is, without binding.
      window.addEventListener("pointercancel", stop);
   };

   // Drag on the line itself moves it with the rest of the selection (React Flow drags nodes only).
   // Ends bound to an element stay bound; loose ends move. A press without a drag stays a click.
   const dragBody = (e: ReactPointerEvent) => {
      const ui = board.ui.get();
      if (e.button !== 0 || ui.tool !== "select" || ui.space || ui.editing) return;
      const sx = e.clientX;
      const sy = e.clientY;
      const start = rf.screenToFlowPosition({ x: sx, y: sy });
      let key: string | null = null;
      let ids: string[] = [];
      const done = { x: 0, y: 0 };
      const move = (ev: PointerEvent) => {
         if (!key) {
            if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < DRAG_MIN) return;
            key = newGestureKey("move");
            if (!board.ui.get().selection.includes(id)) board.select([id]);
            ids = board.ui.get().selection.filter((s) => board.find(s));
         }
         const raw = rf.screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
         const p = board.ui.get().shift ? lockAxis(start, raw) : raw;
         const dx = Math.round(p.x - start.x) - done.x;
         const dy = Math.round(p.y - start.y) - done.y;
         if (!dx && !dy) return;
         board.apply([{ op: "move", ids, dx, dy }], { undoKey: key });
         done.x += dx;
         done.y += dy;
      };
      const up = (ev: PointerEvent) => {
         window.removeEventListener("pointermove", move);
         window.removeEventListener("pointerup", up);
         window.removeEventListener("pointercancel", up);
         if (key && ev.type === "pointerup") swallowNextClick();
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
   };

   const handles = selected && single && !editing;
   const labelSize = Math.round(FONT[st.strokeWidth === "s" ? "s" : "m"] * 0.9);
   return (
      <>
         {/* The press can land on any of these paths (the visible stroke is on top of the wide hit path). */}
         <g onPointerDown={dragBody} style={{ cursor: "move" }}>
            <path
               d={geo.path}
               fill="none"
               stroke="transparent"
               strokeWidth={20}
               className="react-flow__edge-interaction"
            />
            {selected && (
               <path
                  d={geo.path}
                  fill="none"
                  className="cv-sel-halo"
                  stroke="var(--cv-sel)"
                  strokeWidth={sw + 4}
                  strokeOpacity={0.35}
                  strokeLinecap="round"
               />
            )}
            <path d={geo.path} fill="none" stroke={color} strokeWidth={sw} strokeLinecap="round" />
            {geo.heads && (
               <path
                  d={geo.heads}
                  fill="none"
                  stroke={color}
                  strokeWidth={sw}
                  strokeLinecap="round"
                  strokeLinejoin="round"
               />
            )}
         </g>
         <EdgeLabelRenderer>
            {(arrow.label || editing) && (
               <div
                  data-element={id}
                  className="nodrag nopan absolute rounded bg-background px-1.5 py-0.5"
                  style={{
                     transform: `translate(-50%, -50%) translate(${geo.mid.x}px, ${geo.mid.y}px)`,
                     pointerEvents: "all",
                     color,
                     fontSize: labelSize,
                     zIndex: 1,
                  }}
                  onDoubleClick={() => board.startEditing(id)}
               >
                  <EditableText
                     value={arrow.label}
                     runs={runsOf(arrow)}
                     editing={editing}
                     rich={{ onChange: (label, runs) => board.setRich(id, "label", label, runs) }}
                     className="text-center font-medium whitespace-pre"
                  />
               </div>
            )}
            {handles &&
               (
                  [
                     ["from", geo.a],
                     ["to", geo.b],
                     ["mid", geo.mid],
                  ] as const
               ).map(([which, p]) => (
                  <div
                     key={which}
                     data-element={id}
                     aria-label={which === "mid" ? "Bend" : "Move or attach the end"}
                     className={`nodrag nopan cv-arrow-handle ${which === "mid" ? "is-mid" : ""}`}
                     style={{ transform: `translate(-50%, -50%) translate(${p.x}px, ${p.y}px)` }}
                     onPointerDown={dragHandle(which)}
                  />
               ))}
         </EdgeLabelRenderer>
      </>
   );
}

type ArrowLine = { arrow: ArrowElement; geo: ArrowGeo; sw: number; color: string };

/**
 * Arrow `id` and its line, kept (the same object) while neither the arrow nor where its line runs
 * changed: other elements moving (each step of a drag) do not render it again.
 */
function useArrowLine(board: Board, id: string, fold: Fold, measureTick: number): ArrowLine | null {
   // A new measure (`measureTick`) can move the line without a document change: read anew.
   // biome-ignore lint/correctness/useExhaustiveDependencies: measureTick starts a fresh read
   const read = useMemo(() => {
      let doc: unknown = null;
      let last: ArrowLine | null = null;
      return () => {
         const cur = board.doc();
         if (cur === doc) return last;
         doc = cur;
         const arrow = cur.elements.find((e): e is ArrowElement => e.id === id && isArrow(e));
         if (!arrow) return (last = null);
         const st = styleOf(arrow);
         const sw = STROKE[st.strokeWidth];
         const geo = arrowGeo(cur, arrow, sw, board.sizes, fold);
         if (last?.arrow === arrow && last.geo.path === geo.path && last.geo.heads === geo.heads)
            return last;
         return (last = { arrow, geo, sw, color: strokeColor(st.color) });
      };
   }, [board, id, fold, measureTick]);
   return useSyncExternalStore(board.store.subscribe, read);
}
