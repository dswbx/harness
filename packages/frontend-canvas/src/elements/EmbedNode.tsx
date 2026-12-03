import { cn, Tooltip } from "@harness/ui";
import { NodeResizer, useViewportStore } from "@xyflow/react";
import { type ReactNode, type Ref, useRef, useSyncExternalStore } from "react";
import { useBoard } from "../board/board";
import { useUi } from "../board/uiState";
import type { CanvasElement } from "../doc/schema";
import type { NoteFile, NoteFiles } from "../notes";
import { HiddenHandle, resizeGesture, resizerLook } from "./nodeParts";

// The shell of elements that show a file's content (a note, an html element; later an app): a card or
// no background, a cover that gives the pointer to the board outside interact mode, a resizer, and a
// flash when the file changes from outside.

/** Below this zoom live content (a frame) is not worth its cost: a placeholder shows instead. */
const LIVE_MIN_ZOOM = 0.3;
/** Screen px around the view in which live content stays mounted. */
const LIVE_MARGIN = 400;

/** The element's file in `panels/`, kept current (the Agent's edits arrive through `panelSourceChanged`). */
export function usePanelFile(files: NoteFiles, path: string): NoteFile {
   return useSyncExternalStore(files.subscribe, () => files.get(path));
}

/** Whether `el` is on screen (with a margin) at a zoom where live content is drawn. */
export function useLive(el: CanvasElement): boolean {
   return useViewportStore((s) => {
      const [tx, ty, z] = s.transform;
      if (z < LIVE_MIN_ZOOM) return false;
      // Not measured yet: assume on screen.
      if (!s.width || !s.height) return true;
      const x = el.x * z + tx;
      const y = el.y * z + ty;
      return (
         x + el.w * z > -LIVE_MARGIN &&
         y + el.h * z > -LIVE_MARGIN &&
         x < s.width + LIVE_MARGIN &&
         y < s.height + LIVE_MARGIN
      );
   });
}

/**
 * The shell: `frame` "card" (default) draws the prompt-box card, "none" nothing (a dashed box on
 * hover). Outside interact mode a cover takes the pointer, so the board drags and selects it like a
 * shape. `version` grows when the file changed from outside: a short violet flash.
 */
export function EmbedShell({
   id,
   selected,
   frame,
   version,
   className,
   bodyRef,
   bodyClassName,
   footer,
   coverTip,
   minWidth,
   minHeight,
   children,
}: {
   id: string;
   selected: boolean;
   frame: "card" | "none" | undefined;
   version: number;
   className?: string;
   bodyRef?: Ref<HTMLDivElement>;
   bodyClassName?: string;
   footer?: ReactNode;
   /** A tooltip on the cover (outside interact mode), e.g. the file's name. */
   coverTip?: ReactNode;
   minWidth: number;
   minHeight: number;
   children: ReactNode;
}) {
   const board = useBoard();
   const editing = useUi(board.ui, (s) => s.editing?.id === id);
   const single = useUi(board.ui, (s) => s.selection.length === 1);
   const hover = useUi(board.ui, (s) => s.hoverTarget === id);
   // Only changes after the first render flash (not a file read on mount).
   const first = useRef(version);
   const changed = version > first.current ? version : 0;
   const card = frame !== "none";
   return (
      <div
         className={cn(
            "relative flex h-full w-full flex-col transition-colors",
            card
               ? cn(
                    "rounded-2xl border bg-card",
                    editing ? "border-ring/60 shadow-overlay" : "shadow-sm dark:border-card",
                 )
               : cn("cv-bare rounded-md", editing && "outline outline-ring/60"),
            hover && "cv-drop-target",
            className,
         )}
      >
         <HiddenHandle />
         <div
            ref={bodyRef}
            className={cn(
               "relative min-h-0 flex-1",
               editing && "nodrag nowheel nopan",
               bodyClassName,
            )}
         >
            {children}
            {/* Outside interact mode this layer takes the pointer: the board drags, selects and pans. */}
            {!editing &&
               (coverTip ? (
                  <Tooltip content={coverTip}>
                     <div className="absolute inset-0" />
                  </Tooltip>
               ) : (
                  <div className="absolute inset-0" />
               ))}
         </div>
         {footer}
         {changed > 0 && (
            <div
               key={changed}
               className="cv-changed pointer-events-none absolute inset-0 rounded-[inherit]"
            />
         )}
         <NodeResizer
            isVisible={selected && single && !editing}
            minWidth={minWidth}
            minHeight={minHeight}
            {...resizeGesture(board)}
            {...resizerLook}
         />
      </div>
   );
}
