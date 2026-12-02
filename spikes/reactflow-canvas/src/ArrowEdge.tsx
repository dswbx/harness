import { EdgeLabelRenderer, type EdgeProps, useReactFlow } from "@xyflow/react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { type ArrowShape, COLORS, FONT, isBound, STROKE } from "./doc";
import { arrowGeometry, bendFromPoint, hitTest, resolveEnd } from "./geometry";
import { EditableText } from "./nodes/EditableText";
import { getState, record, setState, startEditing, swallowNextClick, updateShape, useStore } from "./store";

// Arrow geometry comes from our doc, not from React Flow handle positions.
// Ends clip to the shape outline (rect or ellipse). Curves are a quadratic bezier.

export function ArrowEdge({ id, selected }: EdgeProps) {
  const doc = useStore((s) => s.doc);
  useStore((s) => s.measureTick);
  const editing = useStore((s) => s.editingId === id);
  const single = useStore((s) => s.selection.length === 1);
  const rf = useReactFlow();
  const arrow = doc.shapes.find((s) => s.id === id) as ArrowShape | undefined;
  if (!arrow) return null;

  const sw = STROKE[arrow.strokeWidth];
  const color = COLORS[arrow.color].stroke;
  const geo = arrowGeometry(resolveEnd(doc, arrow.from), resolveEnd(doc, arrow.to), arrow, sw);

  const dragHandle = (which: "from" | "to" | "mid") => (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    record();
    const { a, b } = geo;
    const other = arrow[which === "from" ? "to" : "from"];
    const exclude = new Set(isBound(other) ? [other.shape] : []);
    const toFlow = (ev: PointerEvent) => rf.screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
    const move = (ev: PointerEvent) => {
      const p = toFlow(ev);
      if (which === "mid") {
        updateShape(id, { bend: bendFromPoint(a, b, p) }, { record: false });
        return;
      }
      setState({ hoverTarget: hitTest(getState().doc, p, exclude) });
      updateShape(id, { [which]: { x: p.x, y: p.y } }, { record: false });
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setState({ hoverTarget: null });
      swallowNextClick();
      if (which === "mid") return;
      const hit = hitTest(getState().doc, toFlow(ev), exclude);
      if (hit) updateShape(id, { [which]: { shape: hit } }, { record: false });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const showHandles = selected && single && !editing;
  const labelSize = Math.round(FONT[arrow.strokeWidth === "s" ? "s" : "m"] * 0.9);
  return (
    <>
      <path d={geo.path} fill="none" stroke="transparent" strokeWidth={20} className="react-flow__edge-interaction" />
      {selected && <path d={geo.path} fill="none" stroke="var(--sel)" strokeWidth={sw + 4} strokeOpacity={0.35} strokeLinecap="round" />}
      <path d={geo.path} fill="none" stroke={color} strokeWidth={sw} strokeLinecap="round" />
      {geo.heads && <path d={geo.heads} fill="none" stroke={color} strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" />}
      <EdgeLabelRenderer>
        {(arrow.label || editing) && (
          <div
            data-edit-owner={id}
            className="nodrag nopan absolute rounded px-1.5 py-0.5"
            style={{
              transform: `translate(-50%, -50%) translate(${geo.mid.x}px, ${geo.mid.y}px)`,
              background: "var(--color-background)",
              pointerEvents: "all",
              color,
              fontSize: labelSize,
              zIndex: 1,
            }}
            onDoubleClick={() => startEditing(id)}
          >
            <EditableText value={arrow.label} editing={editing} onChange={(label) => updateShape(id, { label }, { record: false })} className="whitespace-pre text-center font-medium" />
          </div>
        )}
        {showHandles &&
          (
            [
              ["from", geo.a],
              ["to", geo.b],
              ["mid", geo.mid],
            ] as const
          ).map(([which, p]) => (
            <div
              key={which}
              className={`nodrag nopan arrow-handle ${which === "mid" ? "is-mid" : ""}`}
              style={{ transform: `translate(-50%, -50%) translate(${p.x}px, ${p.y}px)` }}
              onPointerDown={dragHandle(which)}
              title={which === "mid" ? "drag to bend" : "drag to move or re-attach"}
            />
          ))}
      </EdgeLabelRenderer>
    </>
  );
}
