import { cn } from "@harness/ui";
import { Handle, type NodeProps, NodeResizeControl, NodeResizer, Position } from "@xyflow/react";
import { File, ImageOff, StickyNote, Terminal } from "lucide-react";
import { useEffect, useState } from "react";
import type { CanvasElement } from "../doc/schema";
import { type Board, newGestureKey, useBoard } from "../view/board";
import type { FlowNode } from "../view/flow";
import { useUi } from "../view/uiState";
import { EditableText } from "./EditableText";
import { FileCard } from "./FileCard";
import { FONT, fillColor, LEADING, STROKE, strokeColor, styleOf } from "./look";
import { TEXT_PAD } from "./make";

/** An edge needs a handle on the nodes at both ends. This one is invisible and not connectable. */
const HiddenHandle = () => (
   <Handle type="source" position={Position.Top} isConnectable={false} className="cv-handle" />
);

function useNodeUi(board: Board, id: string) {
   const editing = useUi(board.ui, (s) => s.editing?.id === id);
   const single = useUi(board.ui, (s) => s.selection.length === 1);
   const hover = useUi(board.ui, (s) => s.hoverTarget === id);
   return { editing, single, hover };
}

/** A resize is one undo step: a new key while it lasts (the board reads it from `ui`). */
const resizeGesture = (board: Board) => ({
   onResizeStart: () => board.ui.set({ gesture: newGestureKey("resize") }),
   onResizeEnd: () => board.ui.set({ gesture: null }),
});

const resizerLook = {
   color: "var(--cv-sel)",
   handleClassName: "cv-resize",
   lineClassName: "cv-line",
};

export function GeoNode({ id, data, selected }: NodeProps<FlowNode>) {
   const board = useBoard();
   const el = data.el as Extract<CanvasElement, { type: "rect" | "ellipse" }>;
   const { editing, single, hover } = useNodeUi(board, id);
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
         <div className="absolute inset-0 flex items-center justify-center overflow-hidden p-3">
            <EditableText
               value={el.label}
               editing={editing}
               onChange={(label) => board.setText(id, "label", label)}
               className="max-w-full text-center font-medium break-words whitespace-pre-wrap"
               style={{
                  fontSize: FONT[st.size],
                  lineHeight: LEADING,
                  color: strokeColor(st.color),
               }}
            />
         </div>
         {/* Last, so the handles are above the label. */}
         <NodeResizer
            isVisible={selected && single && !editing}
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
            editing={editing}
            onChange={(text) => board.setText(id, "text", text)}
            style={{
               padding: `${TEXT_PAD.y}px ${TEXT_PAD.x}px`,
               width: auto ? "max-content" : el.w,
               minWidth: 16,
               minHeight: el.fontSize * LEADING + TEXT_PAD.y * 2,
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

/** An `image` element: the copied image, resized with its aspect ratio kept. */
export function ImageNode({ id, data, selected }: NodeProps<FlowNode>) {
   const board = useBoard();
   const el = data.el as Extract<CanvasElement, { type: "image" }>;
   const { single } = useNodeUi(board, id);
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
            keepAspectRatio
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

const PLACEHOLDER_ICON = { note: StickyNote, terminal: Terminal } as const;

/** Element types this version does not draw yet (note, terminal): a labeled box. */
export function PlaceholderNode({ data }: NodeProps<FlowNode>) {
   const el = data.el;
   const Icon = PLACEHOLDER_ICON[el.type as keyof typeof PLACEHOLDER_ICON] ?? File;
   const name =
      "name" in el ? el.name : "title" in el ? el.title : "path" in el ? el.path : el.type;
   return (
      <div className="flex h-full w-full items-center justify-center gap-2 overflow-hidden rounded-lg border border-dashed border-muted-foreground/40 bg-muted/30 p-2 text-xs text-muted-foreground">
         <HiddenHandle />
         <Icon className="size-4 shrink-0" />
         <span className="truncate">{name}</span>
      </div>
   );
}
