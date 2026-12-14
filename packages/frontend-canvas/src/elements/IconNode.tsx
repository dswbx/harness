import { cn } from "@harness/ui";
import { type NodeProps, NodeResizer } from "@xyflow/react";
import { type Board, useBoard } from "../board/board";
import type { FlowNode } from "../board/flow";
import { useUi } from "../board/uiState";
import { labelAtOf } from "../doc/brace";
import { styleOf } from "../doc/look";
import type { CanvasElement } from "../doc/schema";
import { BoxLabel } from "./BoxLabel";
import { HiddenHandle, resizeGesture, resizerLook } from "./nodeParts";
import { IconMark } from "./ShapeIcon";

type Icon = Extract<CanvasElement, { type: "icon" }>;

/** The icon in its box, as big as the box's short side, on its shape (no input: also used by `canvas_view`). */
export function IconBody({ el }: { el: Icon }) {
   const st = styleOf(el);
   const shape = el.shape ?? "none";
   const box = Math.max(1, Math.min(el.w, el.h));
   return (
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
         <IconMark
            name={el.name}
            color={st.color}
            shape={shape}
            fill={st.fill}
            box={box}
            glyph={shape === "none" ? box : Math.max(1, Math.round(box * 0.56))}
            strokeWidth={st.strokeWidth}
         />
      </div>
   );
}

/** An `icon` element: a Lucide icon in a square box, with an optional label beside it. */
export function IconNode({ id, data, selected }: NodeProps<FlowNode>) {
   const board: Board = useBoard();
   const el = data.el as Icon;
   const editing = useUi(board.ui, (s) => s.editing?.id === id);
   const single = useUi(board.ui, (s) => s.selection.length === 1);
   const hover = useUi(board.ui, (s) => s.hoverTarget === id);
   return (
      <div className={cn("relative h-full w-full", hover && "cv-drop-target")}>
         <HiddenHandle />
         <IconBody el={el} />
         <BoxLabel
            el={el}
            at={labelAtOf(el)}
            editing={editing}
            onChange={(label, runs) => board.setRich(id, "label", label, runs)}
         />
         {/* Icons are square: a resize always keeps the ratio. */}
         <NodeResizer
            isVisible={selected && single && !editing}
            keepAspectRatio
            minWidth={16}
            minHeight={16}
            {...resizeGesture(board)}
            {...resizerLook}
         />
      </div>
   );
}
