import { EdgeLabelRenderer, type EdgeProps, useReactFlow } from "@xyflow/react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { newGestureKey, swallowNextClick, useBoard, useDoc } from "../board/board";
import { useUi } from "../board/uiState";
import { arrowGeo, bendFromPoint, endAnchor, hitTest, isLine, snapAngle } from "../doc/geometry";
import { FONT, STROKE, strokeColor, styleOf } from "../doc/look";
import { type ArrowElement, isArrow, isBound } from "../doc/schema";
import { EditableText } from "./EditableText";

/**
 * An arrow. Its line comes from the document (`geometry.ts`), not from React Flow's handles. When
 * it is the only selection it shows three handles: drag an end to move it (drop it on an element
 * to bind it), drag the middle to bend it.
 */
export function ArrowEdge({ id, selected }: EdgeProps) {
   const board = useBoard();
   const doc = useDoc(board);
   useUi(board.ui, (s) => s.measureTick);
   const editing = useUi(board.ui, (s) => s.editing?.id === id);
   const single = useUi(board.ui, (s) => s.selection.length === 1);
   const rf = useReactFlow();
   const arrow = doc.elements.find((e): e is ArrowElement => e.id === id && isArrow(e));
   if (!arrow) return null;

   const st = styleOf(arrow);
   const sw = STROKE[st.strokeWidth];
   const color = strokeColor(st.color);
   const geo = arrowGeo(doc, arrow, sw, board.sizes);

   const dragHandle = (which: "from" | "to" | "mid") => (e: ReactPointerEvent) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      const key = newGestureKey("arrow");
      const { a, b } = geo;
      const other = arrow[which === "from" ? "to" : "from"];
      const exclude = new Set([id, ...(isBound(other) ? [other.element] : [])]);
      // Lines (`heads: "none"`) never bind, so their ends skip the hit test and the drop-target
      // highlight. An arrow switched to no heads is a line from then on: ends already bound stay
      // bound until moved, but a moved end only ever becomes a point.
      const binds = !isLine(arrow);
      const anchor = endAnchor(board.doc(), other, board.sizes);
      const toFlow = (ev: PointerEvent) =>
         rf.screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
      const move = (ev: PointerEvent) => {
         const p = toFlow(ev);
         if (which === "mid") {
            const bend = bendFromPoint(a, b, p);
            const cur = board.find(id);
            if (cur && isArrow(cur) && cur.bend !== bend)
               board.apply([{ op: "update", id, patch: { bend } }], { undoKey: key });
            return;
         }
         const hit = binds ? hitTest(board.doc(), p, exclude, board.sizes) : null;
         board.ui.set({ hoverTarget: hit });
         // Shift: 15° steps relative to the other end (unless the end is about to bind).
         const q = board.ui.get().shift && !hit ? snapAngle(anchor, p) : p;
         board.apply([{ op: "connect", id, end: which, target: { x: q.x, y: q.y } }], {
            undoKey: key,
         });
      };
      const up = (ev: PointerEvent) => {
         window.removeEventListener("pointermove", move);
         window.removeEventListener("pointerup", up);
         board.ui.set({ hoverTarget: null });
         swallowNextClick();
         if (which === "mid") return;
         const hit = binds ? hitTest(board.doc(), toFlow(ev), exclude, board.sizes) : null;
         if (hit)
            board.apply([{ op: "connect", id, end: which, target: { element: hit } }], {
               undoKey: key,
            });
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
   };

   const handles = selected && single && !editing;
   const labelSize = Math.round(FONT[st.strokeWidth === "s" ? "s" : "m"] * 0.9);
   return (
      <>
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
                     editing={editing}
                     onChange={(label) => board.setText(id, "label", label)}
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
