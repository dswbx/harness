import { lineTone, toneStyle } from "@harness/frontend-kit/tasks";
import { cn } from "@harness/ui";
import { EdgeLabelRenderer, type EdgeProps } from "@xyflow/react";
import { useBoard, useDoc } from "../board/board";
import { useBoardOptions } from "../board/boardOptions";
import { DEP_ROUTE } from "../board/deps";
import type { FlowEdge } from "../board/flow";
import { useUi } from "../board/uiState";
import { arrowGeometry, resolveEnd } from "../doc/geometry";

/** Line width, canvas px: at rest, and lit (a link at an end selected). As `DepEdge`. */
const WIDTH = 1.5;
const LIT_WIDTH = 2.5;
/** A sub-issue line at rest: the blue mixed toward the gray, as a status color at rest. */
const SUB_REST = "color-mix(in oklab, var(--cv-blue) 55%, var(--muted-foreground))";

/** The relation label of each kind of line (board option "Relation labels"). */
const LABEL = { sub_issue: "Sub-issue", blocks: "Blocks" } as const;

/**
 * A Linear relation line (ADR 0045) between two Linear links: a step arrow between their
 * edges (round corners), as a Dependency Line. `sub_issue` (parent -> sub-issue) is solid blue;
 * `blocks` (blocker -> blocked) looks like a task card's `blocks` line of a task with no status
 * color. Read only: no clicks, no toolbar.
 * Lit (full color, thicker) while a link at either end is selected. With the board option
 * `linearLabels` it says its relation at its middle (`LABEL`).
 */
export function LinearEdge({ source, target, data }: EdgeProps<FlowEdge>) {
   const board = useBoard();
   const doc = useDoc(board);
   const labels = useBoardOptions().linearLabels;
   const lit = useUi(board.ui, (s) => s.selection.includes(source) || s.selection.includes(target));
   const geo = arrowGeometry(
      resolveEnd(doc, { element: source }, board.sizes),
      resolveEnd(doc, { element: target }, board.sizes),
      DEP_ROUTE,
      WIDTH,
   );
   const kind = data?.kind === "sub_issue" ? "sub_issue" : "blocks";
   const look = toneStyle(lineTone("blocks", undefined), lit);
   const stroke =
      kind === "sub_issue" ? (lit ? "var(--cv-blue)" : SUB_REST) : (look.paint ?? "currentColor");
   const width = lit ? LIT_WIDTH : WIDTH;
   return (
      <>
         <g
            className={cn("cv-linear", kind === "blocks" && look.className)}
            data-kind={kind}
            data-lit={lit || undefined}
            pointerEvents="none"
         >
            <path d={geo.path} fill="none" strokeWidth={width} style={{ stroke }} />
            <path
               d={geo.heads}
               fill="none"
               strokeWidth={width}
               strokeLinecap="round"
               strokeLinejoin="round"
               style={{ stroke }}
            />
         </g>
         {labels && (
            <EdgeLabelRenderer>
               <div
                  className="cv-linear-label absolute rounded bg-background px-1 text-[10px] leading-4 font-medium whitespace-nowrap"
                  data-kind={kind}
                  style={{
                     transform: `translate(-50%, -50%) translate(${geo.mid.x}px, ${geo.mid.y}px)`,
                     color: stroke,
                     pointerEvents: "none",
                  }}
               >
                  {LABEL[kind]}
               </div>
            </EdgeLabelRenderer>
         )}
      </>
   );
}
