import { cn } from "@harness/ui";
import { type NodeProps, NodeResizeControl, NodeResizer } from "@xyflow/react";
import { File, ImageOff } from "lucide-react";
import { useEffect, useState } from "react";
import { type Board, useBoard } from "../board/board";
import type { FlowNode } from "../board/flow";
import { useUi } from "../board/uiState";
import {
   FONT,
   fillColor,
   LEADING,
   STROKE,
   sizeOfFont,
   strokeColor,
   styleOf,
   unknownLabel,
} from "../doc/look";
import { TEXT_PAD } from "../doc/make";
import { largestSize, runsOf } from "../doc/runs";
import type { CanvasElement } from "../doc/schema";
import { iconInline, labelLayout } from "../doc/shapeIcon";
import { EditableText } from "./EditableText";
import { FileCard } from "./FileCard";
import { HiddenHandle, resizeGesture, resizerLook, useShift } from "./nodeParts";
import { InlineShapeIcon, PlacedShapeIcon } from "./ShapeIcon";

function useNodeUi(board: Board, id: string) {
   const editing = useUi(board.ui, (s) => s.editing?.id === id);
   const single = useUi(board.ui, (s) => s.selection.length === 1);
   const hover = useUi(board.ui, (s) => s.hoverTarget === id);
   return { editing, single, hover };
}

export function GeoNode({ id, data, selected }: NodeProps<FlowNode>) {
   const board = useBoard();
   const el = data.el as Extract<CanvasElement, { type: "rect" | "ellipse" }>;
   const { editing, single, hover } = useNodeUi(board, id);
   const shift = useShift(board);
   const st = styleOf(el);
   const sw = STROKE[st.strokeWidth];
   const common = {
      fill: fillColor(st.color, st.fill),
      stroke: strokeColor(st.color),
      strokeWidth: sw,
   };
   return (
      <div className={cn("relative h-full w-full", hover && "cv-drop-target")}>
         <HiddenHandle />
         <svg
            className="pointer-events-none absolute inset-0 overflow-visible"
            width={el.w}
            height={el.h}
            aria-hidden
         >
            {el.type === "rect" ? (
               <rect
                  x={sw / 2}
                  y={sw / 2}
                  width={Math.max(0, el.w - sw)}
                  height={Math.max(0, el.h - sw)}
                  rx={10}
                  {...common}
               />
            ) : (
               <ellipse
                  cx={el.w / 2}
                  cy={el.h / 2}
                  rx={Math.max(0, (el.w - sw) / 2)}
                  ry={Math.max(0, (el.h - sw) / 2)}
                  {...common}
               />
            )}
         </svg>
         <div
            className="absolute inset-0 flex overflow-hidden p-3"
            style={labelLayout(el, iconInline(el))}
         >
            <InlineShapeIcon el={el} />
            <EditableText
               value={el.label}
               runs={runsOf(el)}
               editing={editing}
               rich={{
                  base: st.size,
                  onChange: (label, runs) => board.setRich(id, "label", label, runs),
               }}
               className="max-w-full min-w-0 font-medium break-words whitespace-pre-wrap"
               style={{
                  fontSize: FONT[st.size],
                  lineHeight: LEADING,
                  color: strokeColor(st.color),
                  textAlign: labelLayout(el, false).textAlign,
               }}
            />
         </div>
         <PlacedShapeIcon el={el} />
         {/* Last, so the handles are above the label. */}
         <NodeResizer
            isVisible={selected && single && !editing}
            keepAspectRatio={shift}
            minWidth={16}
            minHeight={16}
            {...resizeGesture(board)}
            {...resizerLook}
         />
      </div>
   );
}

export function TextNode({ id, data, selected }: NodeProps<FlowNode>) {
   const board = useBoard();
   const el = data.el as Extract<CanvasElement, { type: "text" }>;
   const { editing, single, hover } = useNodeUi(board, id);
   const visible = selected && single && !editing;
   const auto = el.w <= 0;
   return (
      <div className={cn(hover && "cv-drop-target")}>
         <HiddenHandle />
         {visible &&
            (["left", "right"] as const).map((p) => (
               <NodeResizeControl
                  key={p}
                  position={p}
                  resizeDirection="horizontal"
                  minWidth={24}
                  {...resizeGesture(board)}
                  color="var(--cv-sel)"
                  className="cv-resize cv-resize-side"
               />
            ))}
         <EditableText
            value={el.text}
            runs={runsOf(el)}
            editing={editing}
            rich={{
               base: sizeOfFont(el.fontSize),
               bold: el.weight === "bold",
               onChange: (text, runs) => board.setRich(id, "text", text, runs),
            }}
            style={{
               padding: `${TEXT_PAD.y}px ${TEXT_PAD.x}px`,
               width: auto ? "max-content" : el.w,
               minWidth: 16,
               minHeight: largestSize(runsOf(el), el.fontSize) * LEADING + TEXT_PAD.y * 2,
               whiteSpace: auto ? "pre" : "pre-wrap",
               overflowWrap: "break-word",
               fontSize: el.fontSize,
               lineHeight: LEADING,
               fontWeight: el.weight === "bold" ? 700 : 400,
               textAlign:
                  el.align === "start" ? "left" : el.align === "middle" ? "center" : "right",
               color: strokeColor(styleOf(el).color),
            }}
         />
         {/* Empty and not editing (a text from the file): keep a box to select. */}
         {!editing && !el.text && (
            <div style={{ width: auto ? 16 : el.w, height: el.fontSize * LEADING }} />
         )}
      </div>
   );
}

export function PointNode() {
   return <HiddenHandle />;
}

/** An image of the board as a data URL (null while it loads, `false` when it cannot be read). */
function useImage(board: Board, path: string): string | null | false {
   const [url, setUrl] = useState<string | null | false>(() => board.store.imageNow(path) ?? null);
   useEffect(() => {
      let live = true;
      const now = board.store.imageNow(path);
      if (now) return setUrl(now);
      board.store.image(path).then(
         (u) => live && setUrl(u),
         () => live && setUrl(false),
      );
      return () => {
         live = false;
      };
   }, [board, path]);
   return url;
}

/** An `image` element: the copied image, resized with its aspect ratio kept (Shift resizes freely). */
export function ImageNode({ id, data, selected }: NodeProps<FlowNode>) {
   const board = useBoard();
   const el = data.el as Extract<CanvasElement, { type: "image" }>;
   const { single } = useNodeUi(board, id);
   const shift = useShift(board);
   const url = useImage(board, el.path);
   const name = el.path.split("/").pop() ?? el.path;
   return (
      <div className="relative h-full w-full">
         <HiddenHandle />
         {url ? (
            <img
               src={url}
               alt={name}
               draggable={false}
               className="pointer-events-none block h-full w-full rounded-sm object-contain select-none"
            />
         ) : (
            <div className="flex h-full w-full items-center justify-center gap-2 overflow-hidden rounded-lg border border-dashed border-muted-foreground/40 bg-muted/30 p-2 text-xs text-muted-foreground">
               {url === false && <ImageOff className="size-4 shrink-0" />}
               <span className="truncate">{url === false ? `${name} cannot be read` : name}</span>
            </div>
         )}
         <NodeResizer
            isVisible={selected && single}
            keepAspectRatio={!shift}
            minWidth={16}
            minHeight={16}
            {...resizeGesture(board)}
            {...resizerLook}
         />
      </div>
   );
}

/** A `file` element: icon, name and size. Double-click opens it in its default app. */
export function FileNode({ data }: NodeProps<FlowNode>) {
   return (
      <div className="h-full w-full">
         <HiddenHandle />
         <FileCard el={data.el as Extract<CanvasElement, { type: "file" }>} />
      </div>
   );
}

/** An element type this version does not know (a newer build wrote it): a labeled box. */
export function PlaceholderNode({ id, data, selected }: NodeProps<FlowNode>) {
   const board = useBoard();
   const { single } = useNodeUi(board, id);
   const shift = useShift(board);
   return (
      <div className="flex h-full w-full items-center justify-center gap-2 overflow-hidden rounded-lg border border-dashed border-muted-foreground/40 bg-muted/30 p-2 text-xs text-muted-foreground">
         <HiddenHandle />
         <File className="size-4 shrink-0" />
         <span className="line-clamp-3 text-center break-words">{unknownLabel(data.el.type)}</span>
         <NodeResizer
            isVisible={selected && single}
            keepAspectRatio={shift}
            minWidth={16}
            minHeight={16}
            {...resizeGesture(board)}
            {...resizerLook}
         />
      </div>
   );
}
