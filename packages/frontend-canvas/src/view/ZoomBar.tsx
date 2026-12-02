import { Button, cn, Tooltip } from "@harness/ui";
import { useReactFlow, useViewport } from "@xyflow/react";
import { Minus, Plus } from "lucide-react";
import { FIT_MAX_ZOOM, FIT_PADDING, PANEL } from "./chrome";

const BTN = "h-8 min-w-8 rounded-md px-2 text-xs text-muted-foreground [&_svg]:size-4";

/** Bottom right: zoom out, the zoom level (click: 100%), zoom in, fit. */
export function ZoomBar() {
   const { zoom } = useViewport();
   const rf = useReactFlow();
   return (
      <div
         className={cn(
            PANEL,
            "absolute right-[calc(0.75rem+var(--cv-chat-right,0px))] bottom-3 flex items-center gap-0.5 p-1",
         )}
      >
         <Tooltip content="Zoom out">
            <Button
               variant="ghost"
               size="sm"
               aria-label="Zoom out"
               className={BTN}
               onClick={() => void rf.zoomOut()}
            >
               <Minus />
            </Button>
         </Tooltip>
         <Tooltip content="Zoom to 100%" shortcut={["⇧", "0"]}>
            <Button
               variant="ghost"
               size="sm"
               className={cn(BTN, "w-14 tabular-nums")}
               onClick={() => void rf.zoomTo(1, { duration: 150 })}
            >
               {Math.round(zoom * 100)}%
            </Button>
         </Tooltip>
         <Tooltip content="Zoom in">
            <Button
               variant="ghost"
               size="sm"
               aria-label="Zoom in"
               className={BTN}
               onClick={() => void rf.zoomIn()}
            >
               <Plus />
            </Button>
         </Tooltip>
         <Tooltip content="Zoom to fit" shortcut={["⇧", "1"]}>
            <Button
               variant="ghost"
               size="sm"
               className={BTN}
               onClick={() =>
                  void rf.fitView({ padding: FIT_PADDING, maxZoom: FIT_MAX_ZOOM, duration: 200 })
               }
            >
               Fit
            </Button>
         </Tooltip>
      </div>
   );
}
