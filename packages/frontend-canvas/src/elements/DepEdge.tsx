import type { TaskDepKind } from "@harness/api";
import { lineTone, toneStyle } from "@harness/frontend-kit/tasks";
import { Button, cn, ToggleGroup, ToggleGroupItem } from "@harness/ui";
import { EdgeLabelRenderer, type EdgeProps, useViewportStore } from "@xyflow/react";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { type Board, useBoard, useDoc } from "../board/board";
import { PANEL } from "../board/chrome";
import { depLineTasks } from "../board/deps";
import type { FlowEdge } from "../board/flow";
import { useBoardTasks } from "../board/tasks";
import { useUi } from "../board/uiState";
import { arrowGeometry, type Pt, resolveEnd } from "../doc/geometry";

/** Line width, canvas px: at rest, and lit (hovered, selected, or a card at an end selected). */
const WIDTH = 1.5;
const LIT_WIDTH = 2.5;
/** Width of the invisible stroke that takes clicks, canvas px. */
const HIT_WIDTH = 14;
const LINE = { bend: 0, heads: "end" } as const;

/**
 * A Dependency Line (ADR 0041) from card `source` (the task waited on) to card `target` (the task
 * that waits): a straight arrow between the card edges, solid for `blocks`, dashed for
 * `follow_up`. Drawn from the tasks' deps, not a document element. Its color is the Graph view's:
 * the status color of the task waited on (`lineTone`), muted at rest, full and thicker when lit
 * (hovered, or a card at either end selected). A click selects it (board ui state, not the element
 * selection); the selected line is blue and has a toolbar at its middle.
 */
export function DepEdge({ id, source, target, data }: EdgeProps<FlowEdge>) {
   const board = useBoard();
   const doc = useDoc(board);
   const tasks = useBoardTasks();
   const selected = useUi(board.ui, (s) => s.depLine === id);
   const endSelected = useUi(
      board.ui,
      (s) => s.selection.includes(source) || s.selection.includes(target),
   );
   const [hover, setHover] = useState(false);
   const geo = arrowGeometry(
      resolveEnd(doc, { element: source }, board.sizes),
      resolveEnd(doc, { element: target }, board.sizes),
      LINE,
      WIDTH,
   );
   const kind: TaskDepKind = data?.kind === "follow_up" ? "follow_up" : "blocks";
   const dash = kind === "follow_up" ? "6 5" : undefined;
   const from = depLineTasks(id)?.from;
   const tone = lineTone(kind, from ? tasks.byId?.get(from) : undefined);
   const lit = selected || hover || endSelected;
   const look = toneStyle(tone, lit);
   const paint = { stroke: selected ? "var(--cv-sel)" : (look.paint ?? "currentColor") };
   const width = lit ? LIT_WIDTH : WIDTH;
   return (
      <>
         <g
            className={cn("cv-dep", look.className)}
            data-kind={kind}
            data-tone={tone}
            data-lit={lit || undefined}
         >
            <path
               className="cv-dep-hit"
               d={geo.path}
               fill="none"
               strokeWidth={HIT_WIDTH}
               onPointerEnter={() => setHover(true)}
               onPointerLeave={() => setHover(false)}
            />
            <path
               d={geo.path}
               fill="none"
               strokeWidth={width}
               strokeDasharray={dash}
               pointerEvents="none"
               style={paint}
            />
            <path
               d={geo.heads}
               fill="none"
               strokeWidth={width}
               strokeLinecap="round"
               strokeLinejoin="round"
               pointerEvents="none"
               style={paint}
            />
         </g>
         {selected && <DepToolbar board={board} kind={kind} at={geo.mid} />}
      </>
   );
}

/** Blocks, Follow-up and Remove for the selected line, above its middle; screen size at any zoom. */
function DepToolbar({ board, kind, at }: { board: Board; kind: TaskDepKind; at: Pt }) {
   const zoom = useViewportStore((s) => s.transform[2]);
   return (
      <EdgeLabelRenderer>
         <div
            className={cn(PANEL, "cv-ui nodrag nopan absolute flex items-center gap-1 p-1")}
            style={{
               transformOrigin: "0 0",
               transform: `translate(${at.x}px, ${at.y}px) scale(${1 / zoom}) translate(-50%, calc(-100% - 10px))`,
            }}
            onDoubleClick={(e) => e.stopPropagation()}
         >
            <ToggleGroup
               type="single"
               aria-label="Dependency kind"
               value={kind}
               onValueChange={(v) => {
                  if (v) board.setDepLineKind(v as TaskDepKind);
               }}
               className="flex rounded-lg"
            >
               <ToggleGroupItem value="blocks" className="rounded-md px-2 text-xs">
                  Blocks
               </ToggleGroupItem>
               <ToggleGroupItem value="follow_up" className="rounded-md px-2 text-xs">
                  Follow-up
               </ToggleGroupItem>
            </ToggleGroup>
            <div className="mx-0.5 h-5 w-px bg-border" />
            <Button
               size="sm"
               variant="ghost"
               className="h-7 px-2 text-xs text-destructive hover:text-destructive"
               onClick={board.removeDepLine}
            >
               <Trash2 className="size-3.5" />
               Remove
            </Button>
         </div>
      </EdgeLabelRenderer>
   );
}
