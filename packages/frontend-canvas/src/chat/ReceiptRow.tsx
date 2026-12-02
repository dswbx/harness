import type { TranscriptSlots } from "@harness/frontend-kit";
import { Button, cn } from "@harness/ui";
import { useReactFlow, useViewportStore } from "@xyflow/react";
import { Shapes } from "lucide-react";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { changedIds } from "../doc/changes";
import { boxOf } from "../doc/schema";
import { useBoard } from "../view/board";
import { FIT_MAX_ZOOM } from "../view/chrome";
import { type Receipt, receiptsOf } from "./receipts";
import { selectedElements } from "./selection";

/** Room (screen px) around elements a receipt's Show zooms to. */
const SHOW_PAD = 80;

/**
 * The transcript slot that shows each Turn receipt under its row (any Thread's: a receipt's row is
 * in one Thread only). Must render inside `BoardView`.
 */
export function useReceiptSlots(): TranscriptSlots {
   const board = useBoard();
   const rf = useReactFlow();
   const width = useViewportStore((s) => s.width);
   const height = useViewportStore((s) => s.height);
   const receipts = receiptsOf(board.store);
   const list = useSyncExternalStore(receipts.subscribe, receipts.get);
   const show = useCallback(
      (r: Receipt) => {
         const els = selectedElements(board.doc(), changedIds(r.counts));
         if (!els.length) return;
         const boxes = els.map(boxOf);
         const x0 = Math.min(...boxes.map((b) => b.x));
         const y0 = Math.min(...boxes.map((b) => b.y));
         const x1 = Math.max(...boxes.map((b) => b.x + b.w));
         const y1 = Math.max(...boxes.map((b) => b.y + b.h));
         const zoom = Math.max(
            0.1,
            Math.min(
               FIT_MAX_ZOOM,
               (width - 2 * SHOW_PAD) / Math.max(1, x1 - x0),
               (height - 2 * SHOW_PAD) / Math.max(1, y1 - y0),
            ),
         );
         void rf.setViewport(
            {
               x: width / 2 - ((x0 + x1) / 2) * zoom,
               y: height / 2 - ((y0 + y1) / 2) * zoom,
               zoom,
            },
            { duration: 300 },
         );
         board.flash(els.map((e) => e.id));
      },
      [board, rf, width, height],
   );
   return useMemo<TranscriptSlots>(
      () => ({
         afterRow: (rowId) =>
            list
               .filter((r) => r.anchor === rowId)
               .map((r) => (
                  <ReceiptRow
                     key={r.id}
                     receipt={r}
                     onShow={() => show(r)}
                     onUndo={() => receipts.undo(r.id)}
                  />
               )),
      }),
      [list, show, receipts],
   );
}

/** A Turn's changes to the board, under its last row: Show zooms to them, Undo takes them back. */
function ReceiptRow({
   receipt,
   onShow,
   onUndo,
}: {
   receipt: Receipt;
   onShow: () => void;
   onUndo: () => void;
}) {
   return (
      <div className="mt-3 flex items-center gap-2 rounded-lg border bg-muted/40 py-1 pr-1 pl-2.5 text-xs">
         <Shapes className="size-3.5 shrink-0 text-violet-500" />
         <span className={cn("min-w-0 flex-1 truncate", receipt.undone && "line-through")}>
            {receipt.label}
         </span>
         {receipt.undone ? (
            <span className="px-2 text-muted-foreground">Undone</span>
         ) : (
            <>
               <Button variant="ghost" size="sm" className="h-6 px-2" onClick={onShow}>
                  Show
               </Button>
               <Button variant="ghost" size="sm" className="h-6 px-2" onClick={onUndo}>
                  Undo
               </Button>
            </>
         )}
      </div>
   );
}
