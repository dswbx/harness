import { cn } from "@harness/ui";
import { type NodeProps, NodeResizer, useViewportStore } from "@xyflow/react";
import { Frame, Maximize2, Minimize2 } from "lucide-react";
import { type CSSProperties, useMemo, useSyncExternalStore } from "react";
import { type Board, newGestureKey, useBoard } from "../board/board";
import type { FlowNode } from "../board/flow";
import { useUi } from "../board/uiState";
import { frameMembers } from "../doc/frames";
import { fillColor, strokeColor, styleOf } from "../doc/look";
import type { CanvasElement, FrameElement } from "../doc/schema";
import { EditableText } from "./EditableText";
import { HiddenHandle, resizerLook, useShift } from "./nodeParts";

/** Height of a collapsed frame's header, in canvas px. */
const HEAD = 34;
/** How far (screen px) inside an open frame's edge a press picks the frame. */
const EDGE = 6;

/**
 * A frame (GLOSSARY "Frame"). Open: a box drawn behind its members, its name above the top-left
 * corner. Only the name and the edge take the pointer (a press inside starts a marquee), the whole
 * box once it is selected (to drag it). Collapsed: a card with the name, the member count and a
 * small map of the members; a double-click opens it over the board (`BoardView`).
 */
export function FrameNode({ id, data, selected }: NodeProps<FlowNode>) {
   const board = useBoard();
   const el = data.el as FrameElement;
   const editing = useUi(board.ui, (s) => s.editing?.id === id);
   const single = useUi(board.ui, (s) => s.selection.length === 1);
   const zoom = useViewportStore((s) => s.transform[2]);
   const shift = useShift(board);
   if (el.collapsed) return <FrameCard board={board} el={el} editing={editing} />;
   const edge = EDGE / zoom;
   const look = styleOf(el);
   return (
      <div className={cn("cv-frame relative h-full w-full", selected && "is-selected")}>
         <HiddenHandle />
         <div
            className="cv-frame-box absolute inset-0"
            style={
               {
                  borderWidth: 1.5 / zoom,
                  // No fill by default (the style panel sets one); a color other than ink tints the edge.
                  background: fillColor(look.color, look.fill),
                  ...(look.color !== "white" && {
                     "--cv-frame-edge": `color-mix(in oklab, ${strokeColor(look.color)} 60%, transparent)`,
                  }),
               } as CSSProperties
            }
         />
         {(["top", "right", "bottom", "left"] as const).map((side) => (
            <div
               key={side}
               className="cv-frame-edge absolute"
               style={
                  side === "top" || side === "bottom"
                     ? { left: 0, right: 0, height: edge, [side]: -edge / 2 }
                     : { top: 0, bottom: 0, width: edge, [side]: -edge / 2 }
               }
            />
         ))}
         <div
            className="cv-frame-label absolute bottom-full left-0 flex items-center gap-1 pb-1"
            style={{ transform: `scale(${1 / zoom})`, transformOrigin: "0 100%" }}
         >
            <EditableText
               value={el.name}
               editing={editing}
               onChange={(name) => board.setText(id, "name", name)}
               className="max-w-80 truncate px-0.5 text-[13px] font-medium whitespace-pre text-muted-foreground"
            />
            {!editing && (
               <button
                  type="button"
                  aria-label="Collapse frame"
                  title="Collapse frame"
                  className="nodrag grid size-5 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                  onClick={(e) => {
                     e.stopPropagation();
                     board.setCollapsed(id, true);
                  }}
               >
                  <Minimize2 className="size-3" />
               </button>
            )}
         </div>
         <NodeResizer
            isVisible={selected && single && !editing}
            keepAspectRatio={shift}
            minWidth={40}
            minHeight={40}
            onResizeStart={() => board.ui.set({ gesture: newGestureKey("resize") })}
            onResizeEnd={() => {
               // The frame takes what is now wholly inside it, in the resize's undo step.
               board.capture(id, board.ui.get().gesture ?? undefined);
               board.ui.set({ gesture: null });
            }}
            {...resizerLook}
         />
      </div>
   );
}

/** A collapsed frame: its card. */
function FrameCard({ board, el, editing }: { board: Board; el: FrameElement; editing: boolean }) {
   const members = useMembers(board, el.id);
   return (
      <div className="cv-frame-card flex h-full w-full flex-col overflow-hidden rounded-xl border bg-card shadow-sm">
         <HiddenHandle />
         <div
            className="flex shrink-0 items-center gap-1.5 border-b pr-1 pl-2.5"
            style={{ height: HEAD }}
         >
            <Frame className="size-3.5 shrink-0 text-muted-foreground" />
            <EditableText
               value={el.name}
               editing={editing}
               onChange={(name) => board.setText(el.id, "name", name)}
               className="min-w-0 flex-1 truncate text-[13px] font-semibold whitespace-pre"
            />
            <span className="rounded bg-muted px-1.5 text-[11px] text-muted-foreground tabular-nums">
               {members.length}
            </span>
            <button
               type="button"
               aria-label="Expand frame"
               title="Expand frame"
               className="nodrag grid size-6 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
               onClick={(e) => {
                  e.stopPropagation();
                  board.setCollapsed(el.id, false);
               }}
            >
               <Maximize2 className="size-3.5" />
            </button>
         </div>
         <MemberMap frame={el} members={members} />
      </div>
   );
}

/** The members of frame `id`: the same array while each member is the same object. */
function useMembers(board: Board, id: string): CanvasElement[] {
   const read = useMemo(() => {
      let doc: unknown = null;
      let last: CanvasElement[] = [];
      return () => {
         const cur = board.doc();
         if (cur === doc) return last;
         doc = cur;
         const next = frameMembers(cur, id);
         if (next.length === last.length && next.every((m, i) => m === last[i])) return last;
         return (last = next);
      };
   }, [board, id]);
   return useSyncExternalStore(board.store.subscribe, read);
}

/** The members' boxes, scaled to the card's body: shapes in their color, the rest grey. */
function MemberMap({ frame, members }: { frame: FrameElement; members: CanvasElement[] }) {
   return (
      <svg
         className="min-h-0 w-full flex-1 bg-muted/40"
         viewBox={`${frame.x} ${frame.y} ${Math.max(1, frame.w)} ${Math.max(1, frame.h)}`}
         preserveAspectRatio="xMidYMid meet"
         aria-hidden
      >
         {members.map((m) => {
            if (m.type === "arrow" || m.type === "pin") return null;
            const color =
               m.type === "rect" || m.type === "ellipse" || m.type === "text"
                  ? strokeColor(styleOf(m).color)
                  : "var(--muted-foreground)";
            const w = m.measured?.w ?? m.w;
            const h = m.measured?.h ?? m.h;
            return (
               <rect
                  key={m.id}
                  x={m.x}
                  y={m.y}
                  width={Math.max(1, w)}
                  height={Math.max(1, h)}
                  rx={Math.min(8, w / 4, h / 4)}
                  fill={color}
                  fillOpacity={0.18}
                  stroke={color}
                  strokeOpacity={0.7}
                  strokeWidth={2}
                  vectorEffect="non-scaling-stroke"
               />
            );
         })}
      </svg>
   );
}
