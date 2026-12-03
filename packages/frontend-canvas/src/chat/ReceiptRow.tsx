import type { TranscriptSlots } from "@harness/frontend-kit/conversation";
import { Button, cn } from "@harness/ui";
import { useReactFlow, useViewportStore } from "@xyflow/react";
import { Shapes } from "lucide-react";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useBoard } from "../board/board";
import { cameraFor } from "../board/camera";
import { FIT_MAX_ZOOM } from "../board/chrome";
import { changedIds } from "../doc/changes";
import { boxOf } from "../doc/schema";
import { selectedElements } from "../doc/selection";
import { chatLayoutStore, frameOf, freeArea } from "./layout";
import { type Receipt, receiptsOf, turnAnchors } from "./receipts";

/** Room (screen px) around elements a receipt's Show zooms to. */
const SHOW_PAD = 80;

/**
 * The transcript slot that shows the receipt of each ended Turn of a Thread (`origin`, null: none)
 * under the Turn's last row. `rows`: the Thread's rows; `running`: its running Turn. Must render
 * inside `BoardView`.
 */
export function useReceiptSlots(
   origin: string | null,
   rows: readonly { id: string; type: string }[],
   running: string | null,
): TranscriptSlots {
   const board = useBoard();
   const rf = useReactFlow();
   const width = useViewportStore((s) => s.width);
   const height = useViewportStore((s) => s.height);
   const receipts = receiptsOf(board.store);
   const version = useSyncExternalStore(receipts.subscribe, receipts.version);
   const anchors = useMemo(() => turnAnchors(rows), [rows]);
   // `version`: a new list after each Agent change and Undo.
   const list = useMemo(
      () => (origin && version >= 0 ? receipts.list(origin, anchors, running) : []),
      [receipts, version, origin, anchors, running],
   );
   const show = useCallback(
      (r: Receipt) => {
         const els = selectedElements(board.doc(), changedIds(r.counts));
         if (!els.length) return;
         // In the part of the board the Master Chat leaves free, as the Finder's rows.
         const room = { w: width, h: height };
         const chat = chatLayoutStore(board.store.api.sessionId).get();
         const cam = cameraFor(
            els.map(boxOf),
            freeArea(room, chat.minimized ? null : frameOf(chat, room)),
            { pad: SHOW_PAD, maxZoom: FIT_MAX_ZOOM },
         );
         if (cam) void rf.setViewport(cam, { duration: 300 });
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
                     onUndo={() => receipts.undo(r)}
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
