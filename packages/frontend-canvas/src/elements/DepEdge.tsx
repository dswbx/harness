import type { EdgeProps } from "@xyflow/react";
import { useBoard, useDoc } from "../board/board";
import type { FlowEdge } from "../board/flow";
import { arrowGeometry, resolveEnd } from "../doc/geometry";

/** Line width, canvas px. */
const WIDTH = 1.5;
const LINE = { bend: 0, heads: "end" } as const;

/**
 * A Dependency Line (ADR 0040) from card `source` (the task waited on) to card `target` (the task
 * that waits): a straight arrow between the card edges, solid for `blocks`, dashed for
 * `follow_up`. Drawn from the tasks' deps, not a document element: read only for now.
 */
export function DepEdge({ source, target, data }: EdgeProps<FlowEdge>) {
   const board = useBoard();
   const doc = useDoc(board);
   const geo = arrowGeometry(
      resolveEnd(doc, { element: source }, board.sizes),
      resolveEnd(doc, { element: target }, board.sizes),
      LINE,
      WIDTH,
   );
   const dash = data?.kind === "follow_up" ? "6 5" : undefined;
   return (
      <g className="cv-dep" data-kind={data?.kind} pointerEvents="none">
         <path d={geo.path} fill="none" strokeWidth={WIDTH} strokeDasharray={dash} />
         <path
            d={geo.heads}
            fill="none"
            strokeWidth={WIDTH}
            strokeLinecap="round"
            strokeLinejoin="round"
         />
      </g>
   );
}
