import { Button, cn, Tooltip } from "@harness/ui";
import { MiniMap } from "@xyflow/react";
import { Map as MapIcon } from "lucide-react";
import { memo } from "react";
import { setBoardOptions, useBoardOptions } from "../board/boardOptions";
import { PANEL } from "../board/chrome";
import type { FlowNode } from "../board/flow";
import { MINIMAP, minimapColor } from "./minimapState";

/** The minimap's button, in the bottom-right row before the Finder button. */
export const MinimapButton = memo(function MinimapButton() {
   const open = useBoardOptions().minimap;
   return (
      <div className={cn(PANEL, "p-1")}>
         <Tooltip content={open ? "Hide minimap" : "Show minimap"}>
            <Button
               variant="ghost"
               size="sm"
               aria-label="Minimap"
               aria-pressed={open}
               className={cn(
                  "size-8 rounded-md px-0 text-muted-foreground [&_svg]:size-4",
                  open && "bg-accent text-foreground",
               )}
               onClick={() => setBoardOptions({ minimap: !open })}
            >
               <MapIcon />
            </Button>
         </Tooltip>
      </div>
   );
});

/**
 * The minimap: the whole board small, the view as a frame. A drag pans the board, a wheel zooms it.
 * Pins are not React Flow nodes, so they are not on it; nor are arrows. Open is a board option.
 * Must render inside `BoardView`'s React Flow provider.
 */
export const Minimap = memo(function Minimap() {
   const open = useBoardOptions().minimap;
   if (!open) return null;
   return (
      <MiniMap<FlowNode>
         className={cn(PANEL, "cv-minimap shrink-0 overflow-hidden")}
         style={{ width: MINIMAP.w, height: MINIMAP.h }}
         ariaLabel="Minimap"
         pannable
         zoomable
         nodeColor={(n) => minimapColor(n.data.el)}
         nodeStrokeColor="transparent"
         nodeStrokeWidth={0}
         nodeBorderRadius={4}
         bgColor="var(--card)"
         maskColor="color-mix(in oklab, var(--background) 65%, transparent)"
         maskStrokeColor="color-mix(in oklab, var(--cv-sel) 70%, transparent)"
         maskStrokeWidth={1.5}
      />
   );
});
