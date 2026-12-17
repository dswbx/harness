import { errText } from "@harness/api";
import { useReactFlow } from "@xyflow/react";
import { type RefObject, useEffect, useRef, useState } from "react";
import type { Board } from "../../board/board";
import type { FlowEdge, FlowNode } from "../../board/flow";
import { ExportDialog } from "./ExportDialog";
import { exportOptionsStore, stampedFileName } from "./options";
import { copyExport, type ExportJob, startJob } from "./render";

/**
 * The board's image export (`Board.exporter`): the menu's Export… and ⇧⌘E open the dialog for the
 * selection (nothing selected: the whole board), Board options' Export board… for the whole board,
 * Copy as PNG and ⇧⌘C copy the selection as a PNG with the last options.
 * `name`: the board's name, for the file name (a single selected frame's name goes first).
 */
export function BoardExport({
   board,
   wrap,
   name,
}: {
   board: Board;
   wrap: RefObject<HTMLDivElement | null>;
   name?: string;
}) {
   const rf = useReactFlow<FlowNode, FlowEdge>();
   const [open, setOpen] = useState<{ job: ExportJob; name: string } | null>(null);
   const isOpen = useRef(false);
   const nameRef = useRef(name);
   nameRef.current = name;
   useEffect(() => {
      const start = (whole = false) => {
         const el = wrap.current;
         const job = el ? startJob(board, el, rf.getEdges(), whole) : "The board is not on screen";
         if (typeof job === "string") board.notify(job);
         return typeof job === "string" ? null : job;
      };
      return board.registerExporter({
         open: (opts) => {
            const job = start(opts?.whole);
            if (!job) return;
            isOpen.current = true;
            const frame = opts?.whole ? null : board.selectedFrame();
            setOpen({ job, name: stampedFileName(frame?.name || nameRef.current) });
         },
         copy: () => {
            const job = start();
            if (!job) return;
            const o = { ...exportOptionsStore.get(), format: "png" as const };
            copyExport(job, o).then(
               () => board.notify("Copied as PNG"),
               (e) => board.notify(`Could not copy: ${errText(e)}`),
            );
         },
         isOpen: () => isOpen.current,
      });
   }, [board, rf, wrap]);
   if (!open) return null;
   return (
      <ExportDialog
         job={open.job}
         name={open.name}
         onClose={() => {
            isOpen.current = false;
            setOpen(null);
            wrap.current?.focus({ preventScroll: true });
         }}
      />
   );
}
