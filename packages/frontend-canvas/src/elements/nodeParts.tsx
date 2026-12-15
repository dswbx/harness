import { Handle, Position } from "@xyflow/react";
import { Plus } from "lucide-react";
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

/**
 * "+N not on board" above the card's top-right corner (task cards, Linear links), outside the card
 * so it never squeezes it. A click adds the cards that are missing.
 */
export function NotOnBoard({
   count,
   title,
   onAdd,
}: {
   count: number;
   title: string;
   onAdd: () => void;
}) {
   return (
      <button
         type="button"
         title={title}
         onClick={(e) => {
            e.stopPropagation();
            onAdd();
         }}
         onDoubleClick={(e) => e.stopPropagation()}
         className="nodrag nopan absolute right-0 bottom-full mb-1 flex items-center gap-0.5 rounded-full border border-dashed border-muted-foreground/40 bg-card px-1.5 py-px text-[11px] leading-4 whitespace-nowrap text-muted-foreground hover:bg-accent hover:text-foreground"
      >
         <Plus className="size-2.5" />
         {count} not on board
      </button>
   );
}
