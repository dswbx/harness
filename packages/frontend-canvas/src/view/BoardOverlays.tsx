import { memo } from "react";
import type { Board } from "../board/board";
import { useUi } from "../board/uiState";

/** Outlines the elements in `flash` (an Agent changed them) in violet. */
export const FlashStyle = memo(function FlashStyle({ board }: { board: Board }) {
   const flash = useUi(board.ui, (s) => s.flash);
   if (!flash.length) return null;
   const ids = flash.map((id) => `[data-id="${CSS.escape(id)}"]`);
   const nodes = ids.map((s) => `.harness-canvas .react-flow__node${s}`).join(",");
   const edges = ids.map((s) => `.harness-canvas .react-flow__edge${s}`).join(",");
   return (
      <style>{`${nodes}{outline:2px solid var(--cv-flash);outline-offset:3px;border-radius:4px}${edges}{filter:drop-shadow(0 0 3px var(--cv-flash))}`}</style>
   );
});

/** While files are dragged over the board: a dashed frame. And the board's notice (a refused drop). */
export const FileDropLayer = memo(function FileDropLayer({ board }: { board: Board }) {
   const over = useUi(board.ui, (s) => s.fileOver);
   const notice = useUi(board.ui, (s) => s.notice);
   return (
      <>
         {over && (
            <div className="pointer-events-none absolute inset-2 grid place-items-center rounded-xl border-2 border-dashed border-[var(--cv-sel)] bg-[var(--cv-sel)]/5">
               <span className="rounded-md bg-card px-3 py-1.5 text-sm shadow-overlay">
                  Drop to add to the board
               </span>
            </div>
         )}
         {notice && (
            <div
               role="status"
               className="pointer-events-none absolute top-16 left-1/2 max-w-md -translate-x-1/2 rounded-lg border bg-card px-3 py-2 text-xs text-destructive shadow-overlay"
            >
               {notice}
            </div>
         )}
      </>
   );
});
