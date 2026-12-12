import { cn } from "@harness/ui";
import type { NodeProps } from "@xyflow/react";
import { NodeResizer } from "@xyflow/react";
import { type Board, useBoard } from "../board/board";
import type { FlowNode } from "../board/flow";
import { useUi } from "../board/uiState";
import { bracePath, labelAtOf } from "../doc/brace";
import { STROKE, strokeColor, styleOf } from "../doc/look";
import type { CanvasElement } from "../doc/schema";
import { BoxLabel } from "./BoxLabel";
import { HiddenHandle, resizeGesture, resizerLook, useShift } from "./nodeParts";

type Brace = Extract<CanvasElement, { type: "brace" }>;

/** The brace's strokes, inside its box (no input: also used by `canvas_view`). */
export function BraceSvg({ el }: { el: Brace }) {
   const st = styleOf(el);
   const sw = STROKE[st.strokeWidth];
   return (
      <svg
         className="pointer-events-none absolute inset-0 overflow-visible"
         width={el.w}
         height={el.h}
         aria-hidden
      >
         <path
            d={bracePath(el.facing, el.w, el.h, sw)}
            fill="none"
            stroke={strokeColor(st.color)}
            strokeWidth={sw}
            strokeLinecap="round"
            strokeLinejoin="round"
         />
      </svg>
   );
}

/** A `brace` element: a curly brace with an optional label beside it. Shift keeps its ratio on resize. */
export function BraceNode({ id, data, selected }: NodeProps<FlowNode>) {
   const board: Board = useBoard();
   const el = data.el as Brace;
   const editing = useUi(board.ui, (s) => s.editing?.id === id);
   const single = useUi(board.ui, (s) => s.selection.length === 1);
   const hover = useUi(board.ui, (s) => s.hoverTarget === id);
   const shift = useShift(board);
   return (
      <div className={cn("relative h-full w-full", hover && "cv-drop-target")}>
         <HiddenHandle />
         <BraceSvg el={el} />
         <BoxLabel
            el={el}
            at={labelAtOf(el)}
            editing={editing}
            onChange={(label, runs) => board.setRich(id, "label", label, runs)}
         />
         <NodeResizer
            isVisible={selected && single && !editing}
            keepAspectRatio={shift}
            minWidth={8}
            minHeight={8}
            {...resizeGesture(board)}
            {...resizerLook}
         />
      </div>
   );
}
