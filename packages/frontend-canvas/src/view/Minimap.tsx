import { Button, cn, Tooltip } from "@harness/ui";
import { MiniMap } from "@xyflow/react";
import { Map as MapIcon } from "lucide-react";
import { memo, useState } from "react";
import {
   clampMinimap,
   DEFAULT_BOARD_OPTIONS,
   type MinimapSize,
   setBoardOptions,
   useBoardOptions,
} from "../board/boardOptions";
import { PANEL } from "../board/chrome";
import type { FlowNode } from "../board/flow";
import { minimapColor } from "./minimapState";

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
 * Pins are not React Flow nodes, so they are not on it; nor are arrows. Open and size are board
 * options; the handle at its top left resizes it (it sits bottom right, so it grows up and left).
 * Must render inside `BoardView`'s React Flow provider.
 */
export const Minimap = memo(function Minimap() {
   const { minimap: open, minimapSize } = useBoardOptions();
   // The size while the handle is dragged; stored once on release.
   const [live, setLive] = useState<MinimapSize | null>(null);
   if (!open) return null;
   const size = live ?? minimapSize;
   const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const handle = e.currentTarget;
      handle.setPointerCapture(e.pointerId);
      const from = { x: e.clientX, y: e.clientY, ...size };
      let last = size;
      const move = (ev: PointerEvent) => {
         last = clampMinimap({ w: from.w + from.x - ev.clientX, h: from.h + from.y - ev.clientY });
         setLive(last);
      };
      const end = () => {
         handle.removeEventListener("pointermove", move);
         handle.removeEventListener("pointerup", end);
         handle.removeEventListener("pointercancel", end);
         setBoardOptions({ minimapSize: last });
         setLive(null);
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", end);
      handle.addEventListener("pointercancel", end);
   };
   return (
      <div
         role="group"
         aria-label="Minimap"
         className="group/minimap relative shrink-0"
         style={{ width: size.w, height: size.h }}
      >
         <MiniMap<FlowNode>
            className={cn(PANEL, "cv-minimap overflow-hidden")}
            // React Flow sizes its drawing from these, not from the box.
            style={{ width: size.w, height: size.h }}
            // No `<title>`: it showed as a browser tooltip on hover. The group above names it.
            ariaLabel=""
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
         {/* Resize handle: a corner mark, shown on hover and while dragging. */}
         <div
            aria-hidden
            onPointerDown={onPointerDown}
            onDoubleClick={() =>
               setBoardOptions({ minimapSize: DEFAULT_BOARD_OPTIONS.minimapSize })
            }
            className={cn(
               "pointer-events-auto absolute top-0 left-0 z-10 size-4 cursor-nwse-resize touch-none rounded-tl-xl",
               "border-t-2 border-l-2 border-muted-foreground/70 opacity-0 transition-opacity group-hover/minimap:opacity-100",
               live && "opacity-100",
            )}
         />
      </div>
   );
});
