import type { Board } from "../board/board";
import { isDepLine } from "../board/deps";
import type { FlowEdge } from "../board/flow";
import { isLinearLine } from "../board/linearLinks";

/** Whether the board picks and drags elements (the select tool, Space not held). */
export const selecting = (board: Board) => {
   const { tool, space } = board.ui.get();
   return tool === "select" && !space;
};

/** A click on an edge: selects a Dependency Line (Linear lines are read only). */
export const onEdgeClick = (board: Board, edge: FlowEdge) => {
   if (selecting(board) && isDepLine(edge.id)) board.selectDepLine(edge.id);
};

/** Whether a double-click on this edge edits it (a Dependency or Linear line does not). */
export const editsOnDoubleClick = (edge: FlowEdge) => !isDepLine(edge.id) && !isLinearLine(edge.id);
