import { Handle, NodeResizeControl, NodeResizer, type NodeProps, Position } from "@xyflow/react";
import { COLORS, FONT, type GeoShape, STROKE, type TextShape } from "../doc";
import type { FlowNode } from "../flow";
import { record, updateShape, useStore } from "../store";
import { EditableText } from "./EditableText";

/** Edges need a handle on both nodes. This one is invisible and not connectable. */
export const HiddenHandle = () => <Handle type="source" position={Position.Top} isConnectable={false} className="hidden-handle" />;

export function useNodeUi(id: string) {
  const editing = useStore((s) => s.editingId === id);
  const single = useStore((s) => s.selection.length === 1);
  const hover = useStore((s) => s.hoverTarget === id);
  return { editing, single, hover };
}

const resizerProps = {
  color: "var(--sel)",
  handleClassName: "tl-handle",
  lineClassName: "tl-line",
  onResizeStart: () => record(),
};

export function GeoNode({ id, data, selected }: NodeProps<FlowNode>) {
  const s = data.shape as GeoShape;
  const { editing, single, hover } = useNodeUi(id);
  const sw = STROKE[s.strokeWidth];
  const c = COLORS[s.color];
  const fill = s.fill === "none" ? "transparent" : s.fill === "semi" ? c.semi : c.solid;
  const common = { fill, stroke: c.stroke, strokeWidth: sw };
  return (
    <div className={`relative h-full w-full ${hover ? "is-drop-target" : ""}`}>
      <NodeResizer isVisible={selected && single && !editing} minWidth={16} minHeight={16} {...resizerProps} />
      <HiddenHandle />
      <svg className="pointer-events-none absolute inset-0 overflow-visible" width={s.w} height={s.h}>
        {s.type === "rect" ? (
          <rect x={sw / 2} y={sw / 2} width={Math.max(0, s.w - sw)} height={Math.max(0, s.h - sw)} rx={10} {...common} />
        ) : (
          <ellipse cx={s.w / 2} cy={s.h / 2} rx={Math.max(0, (s.w - sw) / 2)} ry={Math.max(0, (s.h - sw) / 2)} {...common} />
        )}
      </svg>
      <div className="absolute inset-0 flex items-center justify-center overflow-hidden p-3">
        <EditableText
          value={s.label}
          editing={editing}
          onChange={(label) => updateShape(id, { label }, { record: false })}
          className="max-w-full whitespace-pre-wrap break-words text-center font-medium leading-snug"
          style={{ fontSize: FONT[s.size], color: c.stroke }}
        />
      </div>
    </div>
  );
}

export function TextNode({ id, data, selected }: NodeProps<FlowNode>) {
  const s = data.shape as TextShape;
  const { editing, single, hover } = useNodeUi(id);
  const visible = selected && single && !editing;
  return (
    <div className={hover ? "is-drop-target" : ""}>
      <HiddenHandle />
      {visible &&
        (["left", "right"] as const).map((p) => (
          <NodeResizeControl key={p} position={p} resizeDirection="horizontal" minWidth={24} {...resizerProps} className="tl-handle tl-handle-side" />
        ))}
      <EditableText
        value={s.text}
        editing={editing}
        placeholder={editing ? undefined : ""}
        onChange={(text) => updateShape(id, { text }, { record: false })}
        className="px-1 py-0.5 leading-[1.35]"
        style={{
          width: s.w ?? "max-content",
          minWidth: 16,
          minHeight: FONT[s.size] * 1.35,
          whiteSpace: s.w == null ? "pre" : "pre-wrap",
          overflowWrap: "break-word",
          fontSize: FONT[s.size],
          fontWeight: s.weight === "bold" ? 700 : 400,
          textAlign: s.align === "start" ? "left" : s.align === "middle" ? "center" : "right",
          color: COLORS[s.color].stroke,
        }}
      />
    </div>
  );
}

export function PointNode() {
  return <HiddenHandle />;
}
