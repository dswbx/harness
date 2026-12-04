import type { TaskDepKind } from "@harness/api";
import { Button, cn, ToggleGroup, ToggleGroupItem } from "@harness/ui";
import { EdgeLabelRenderer, type EdgeProps, useViewportStore } from "@xyflow/react";
import { Trash2 } from "lucide-react";
import { type Board, useBoard, useDoc } from "../board/board";
import { PANEL } from "../board/chrome";
import type { FlowEdge } from "../board/flow";
import { useUi } from "../board/uiState";
import { arrowGeometry, type Pt, resolveEnd } from "../doc/geometry";

/** Line width, canvas px. */
const WIDTH = 1.5;
/** Width of the invisible stroke that takes clicks, canvas px. */
const HIT_WIDTH = 14;
const LINE = { bend: 0, heads: "end" } as const;

/**
 * A Dependency Line (ADR 0040) from card `source` (the task waited on) to card `target` (the task
 * that waits): a straight arrow between the card edges, solid for `blocks`, dashed for
 * `follow_up`. Drawn from the tasks' deps, not a document element. A click selects it (board ui
 * state, not the element selection); the selected line is blue and has a toolbar at its middle.
 */
export function DepEdge({ id, source, target, data }: EdgeProps<FlowEdge>) {
   const board = useBoard();
   const doc = useDoc(board);
   const selected = useUi(board.ui, (s) => s.depLine === id);
   const geo = arrowGeometry(
      resolveEnd(doc, { element: source }, board.sizes),
      resolveEnd(doc, { element: target }, board.sizes),
      LINE,
      WIDTH,
   );
   const kind = data?.kind ?? "blocks";
   const dash = kind === "follow_up" ? "6 5" : undefined;
   return (
      <>
         <g className={cn("cv-dep", selected && "is-selected")} data-kind={kind}>
            <path className="cv-dep-hit" d={geo.path} fill="none" strokeWidth={HIT_WIDTH} />
            <path
               d={geo.path}
               fill="none"
               strokeWidth={WIDTH}
               strokeDasharray={dash}
               pointerEvents="none"
            />
            <path
               d={geo.heads}
               fill="none"
               strokeWidth={WIDTH}
               strokeLinecap="round"
               strokeLinejoin="round"
               pointerEvents="none"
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
