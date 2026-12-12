import type { TerminalInfo } from "@harness/api";
import { type TerminalHandle, TerminalView } from "@harness/frontend-kit/terminal";
import { Button, cn, Spinner } from "@harness/ui";
import { type NodeProps, NodeResizer, useViewportStore } from "@xyflow/react";
import { SquareTerminal } from "lucide-react";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useBoard } from "../board/board";
import type { FlowNode } from "../board/flow";
import { useUi } from "../board/uiState";
import { type CanvasElement, NO_TERMINAL } from "../doc/schema";
import { HiddenHandle, resizeGesture, resizerLook, useShift } from "./nodeParts";

/** Quiet time after a zoom before the terminal is drawn again at the new zoom. */
const ZOOM_SETTLE_MS = 150;

/**
 * The board's zoom once it stops changing. xterm maps the mouse with its own cell size, which the
 * board's CSS transform does not change: the kit's terminal draws at `fontSize × zoom` inside a box
 * scaled by `1 / zoom`, so selection is right at any zoom. Refitting on every frame of a pinch would
 * be slow, so it follows the zoom only when the zoom stops.
 */
function useSettledZoom(): number {
   const zoom = useViewportStore((s) => s.transform[2]);
   const [settled, setSettled] = useState(zoom);
   useEffect(() => {
      if (zoom === settled) return;
      const t = setTimeout(() => setSettled(zoom), ZOOM_SETTLE_MS);
      return () => clearTimeout(t);
   }, [zoom, settled]);
   return settled;
}

/** The Session's Terminal tabs, kept current (null until the first list). */
function useTerminals(): TerminalInfo[] | null {
   const api = useBoard().store.api;
   const [tabs, setTabs] = useState<TerminalInfo[] | null>(null);
   useEffect(() => {
      let gone = false;
      let off: (() => void) | null = null;
      const refresh = () =>
         void api.terminalList().then(
            (t) => !gone && setTabs(t),
            () => {},
         );
      refresh();
      void api.terminalsChanged(refresh).then((u) => (gone ? u() : (off = u)));
      return () => {
         gone = true;
         off?.();
      };
   }, [api]);
   return tabs;
}

/** Leaves interact mode (a plain Escape goes to the shell). */
const LEAVE_KEY = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "")
   ? "⌘Esc"
   : "Ctrl+Esc";

/**
 * A `terminal` element: one of the Session's Terminal tabs (ADR 0017), drawn by the kit's terminal
 * body. Double-click (or Enter) enters interact mode: the shell gets the keys and the mouse (select
 * text, scroll); ⌘Escape leaves it. Outside it a cover takes the pointer, so the board drags and selects it. Tabs live
 * while the app runs: after a restart (or on a copy, `NO_TERMINAL`) the element offers a new shell.
 */
export function TerminalNode({ id, data, selected }: NodeProps<FlowNode>) {
   const board = useBoard();
   const el = data.el as Extract<CanvasElement, { type: "terminal" }>;
   const editing = useUi(board.ui, (s) => s.editing?.id === id);
   const single = useUi(board.ui, (s) => s.selection.length === 1);
   const hover = useUi(board.ui, (s) => s.hoverTarget === id);
   const shift = useShift(board);
   const zoom = useSettledZoom();
   const tabs = useTerminals();
   const tab = tabs?.find((t) => t.id === el.terminalId);
   const handle = useRef<TerminalHandle | null>(null);
   const onHandle = useCallback((_: number, h: TerminalHandle | null) => {
      handle.current = h;
   }, []);

   // Interact mode gives the shell the focus; leaving it gives the focus back to the board.
   useEffect(() => {
      if (editing) handle.current?.focus();
      else handle.current?.blur();
   }, [editing]);

   return (
      <div
         className={cn(
            "flex h-full w-full flex-col overflow-hidden rounded-xl border bg-background transition-colors",
            editing ? "border-ring/60 shadow-overlay" : "border-border shadow-sm",
            hover && "cv-drop-target",
         )}
      >
         <HiddenHandle />
         <div className="flex h-7 shrink-0 items-center gap-1.5 border-b px-3 text-xs text-muted-foreground">
            <SquareTerminal className="size-3.5 shrink-0" />
            <span className="truncate">
               {tab?.title ??
                  (el.terminalId === NO_TERMINAL ? "Terminal" : `Terminal ${el.terminalId}`)}
            </span>
            {tab?.busy && (
               <span className="size-1.5 shrink-0 rounded-full bg-green-500" aria-label="Running" />
            )}
            <span className="flex-1" />
            {tab && (
               <span className="shrink-0 opacity-60">
                  {editing ? `${LEAVE_KEY} to leave` : "double-click to type"}
               </span>
            )}
         </div>
         <div className={cn("relative min-h-0 flex-1", editing && "nodrag nowheel nopan")}>
            {tabs && !tab ? (
               <div className="flex h-full flex-col items-center justify-center gap-2 p-3 text-center text-xs text-muted-foreground">
                  <span>
                     {el.terminalId === NO_TERMINAL
                        ? "This terminal has no shell yet."
                        : "This terminal ended (its tab was closed or the app restarted)."}
                  </span>
                  <Button
                     size="sm"
                     variant="outline"
                     className="nodrag"
                     onClick={() => void board.restartTerminal(id)}
                  >
                     Start a new shell
                  </Button>
               </div>
            ) : (
               tabs && (
                  <Suspense
                     fallback={
                        <div className="grid h-full place-items-center">
                           <Spinner />
                        </div>
                     }
                  >
                     <TerminalView
                        api={board.store.api}
                        id={el.terminalId}
                        visible
                        autoFocus={false}
                        scale={zoom}
                        onHandle={onHandle}
                        // Its own stacking context: xterm's layers have a z-index, and at zoom 1 (no
                        // scale transform) they would rise above the cover. A press would then start a
                        // text selection whose mouseup React Flow's node drag swallows.
                        className="absolute inset-0 isolate py-1 pl-2"
                     />
                  </Suspense>
               )
            )}
            {/* Outside interact mode this layer takes the pointer: the board drags, selects and pans. */}
            {!editing && tab && <div className="absolute inset-0" />}
         </div>
         <NodeResizer
            keepAspectRatio={shift}
            isVisible={selected && single && !editing}
            minWidth={240}
            minHeight={140}
            {...resizeGesture(board)}
            {...resizerLook}
         />
      </div>
   );
}
