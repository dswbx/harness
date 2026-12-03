import { Handle, Position } from "@xyflow/react";
import { type Board, newGestureKey } from "../board/board";
import { useUi } from "../board/uiState";

/** An edge needs a handle on the nodes at both ends. This one is invisible and not connectable. */
export const HiddenHandle = () => (
   <Handle type="source" position={Position.Top} isConnectable={false} className="cv-handle" />
);

/** A resize is one undo step: a new key while it lasts (the board reads it from `ui`). */
export const resizeGesture = (board: Board) => ({
   onResizeStart: () => board.ui.set({ gesture: newGestureKey("resize") }),
   onResizeEnd: () => board.ui.set({ gesture: null }),
});

/** Shift is held: a resize keeps the aspect ratio (`NodeResizer keepAspectRatio`, read live by xyflow). */
export const useShift = (board: Board) => useUi(board.ui, (s) => s.shift);

export const resizerLook = {
   color: "var(--cv-sel)",
   handleClassName: "cv-resize",
   lineClassName: "cv-line",
};
