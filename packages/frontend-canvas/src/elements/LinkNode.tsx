import { cn, Tooltip } from "@harness/ui";
import { type NodeProps, NodeResizer } from "@xyflow/react";
import { ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import { type Board, useBoard } from "../board/board";
import type { FlowNode } from "../board/flow";
import { useUi } from "../board/uiState";
import { showsAsChip } from "../doc/link";
import type { LinkElement } from "../doc/schema";
import { LinkCard } from "./LinkCard";
import { HiddenHandle, resizeGesture, resizerLook } from "./nodeParts";

/** The preview image's copy in the Session as a data URL; null while it loads or when there is none. */
function useStoredImage(board: Board, path: string | undefined): string | null {
   const [url, setUrl] = useState<string | null>(
      () => (path && board.store.imageNow(path)) || null,
   );
   useEffect(() => {
      if (!path) return setUrl(null);
      let live = true;
      const now = board.store.imageNow(path);
      if (now) return setUrl(now);
      board.store.image(path).then(
         (u) => live && setUrl(u),
         () => live && setUrl(null),
      );
      return () => {
         live = false;
      };
   }, [board, path]);
   return url;
}

/**
 * A `link` element: a card with the page's preview, or a chip (`LinkCard`). A link with no preview
 * yet (made by another window, or the app closed while it was read) reads its page when shown.
 * Double-click or the corner button opens the page in the default browser.
 */
export function LinkNode({ id, data, selected }: NodeProps<FlowNode>) {
   const board = useBoard();
   const el = data.el as LinkElement;
   const single = useUi(board.ui, (s) => s.selection.length === 1);
   const hover = useUi(board.ui, (s) => s.hoverTarget === id);
   const loading = useUi(board.ui, (s) => s.fetching.includes(id));
   const stored = useStoredImage(board, el.preview?.imagePath);
   const missing = !el.preview;
   useEffect(() => {
      if (missing) void board.fetchPreview(id);
   }, [board, id, missing]);
   const chip = showsAsChip(el);
   return (
      <div className={cn("group relative h-full w-full", hover && "cv-drop-target")}>
         <HiddenHandle />
         <Tooltip content={el.url} side="bottom" className="max-w-sm [overflow-wrap:anywhere]">
            <div className="h-full w-full">
               <LinkCard el={el} image={stored ?? el.preview?.image} loading={loading || missing} />
            </div>
         </Tooltip>
         <Tooltip content="Open link">
            <button
               type="button"
               aria-label="Open link"
               onClick={(e) => {
                  e.stopPropagation();
                  board.openLink(id);
               }}
               onDoubleClick={(e) => e.stopPropagation()}
               className={cn(
                  "nodrag nopan absolute flex items-center justify-center rounded-md border border-border bg-background/90 text-muted-foreground opacity-0 shadow-sm transition-opacity group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100",
                  chip ? "top-1/2 right-1.5 size-6 -translate-y-1/2" : "top-2 right-2 size-7",
                  selected && "opacity-100",
               )}
            >
               <ExternalLink className="size-3.5" />
            </button>
         </Tooltip>
         <NodeResizer
            isVisible={selected && single}
            minWidth={chip ? 120 : 200}
            minHeight={chip ? 32 : 80}
            {...resizeGesture(board)}
            {...resizerLook}
         />
      </div>
   );
}
