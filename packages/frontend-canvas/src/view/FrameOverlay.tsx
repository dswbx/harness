import { Button, ContextMenu, ContextMenuTrigger, cn } from "@harness/ui";
import {
   ConnectionMode,
   ReactFlow,
   ReactFlowProvider,
   SelectionMode,
   useViewportStore,
   ViewportPortal,
} from "@xyflow/react";
import { Frame, X } from "lucide-react";
import {
   type PointerEvent as ReactPointerEvent,
   useEffect,
   useLayoutEffect,
   useMemo,
   useRef,
   useState,
} from "react";
import { type Board, newGestureKey, useDoc } from "../board/board";
import { createFlowMapper, type FlowEdge, type FlowNode, ownerOf } from "../board/flow";
import { applyEdgeChanges, applyNodeChanges } from "../board/flowChanges";
import { FoldContext } from "../board/fold";
import { useUi } from "../board/uiState";
import type { FrameElement } from "../doc/schema";
import { ElementMenu, onBoardContextMenu } from "./ElementMenu";
import { edgeTypes, nodeTypes } from "./nodeTypes";

/** Room kept around the overlay window inside the board, px. */
const MARGIN = 32;
/** Height of the window's header, px. */
const HEAD = 40;
/** The smallest the window gets, px. */
const MIN = { w: 280, h: 180 };

type Size = { w: number; h: number };

/**
 * A collapsed frame shown over the board (`ui.openFrame`): a window at the frame's own size, at
 * 100% (smaller when the board is), with a live board of the frame's members. The same `Board`
 * drives it (selection, style panel, undo, the element menu, keys). The corner resizes the window
 * only. Escape, the close button or a press on the board outside closes it.
 */
export function FrameOverlay({ board }: { board: Board }) {
   const openId = useUi(board.ui, (s) => s.openFrame);
   const doc = useDoc(board);
   const frame = openId ? doc.elements.find((e) => e.id === openId) : undefined;
   const live = frame?.type === "frame" && frame.collapsed ? frame : null;

   // The frame went away or was expanded (undo, the Agent): close.
   useEffect(() => {
      if (openId && !live) board.ui.set({ openFrame: null });
   }, [board, openId, live]);

   if (!live) return null;
   return <OverlayWindow key={live.id} board={board} frame={live} />;
}

function OverlayWindow({ board, frame }: { board: Board; frame: FrameElement }) {
   const host = useRef<HTMLDivElement>(null);
   const root = useRef<HTMLDivElement>(null);
   const [space, setSpace] = useState<Size | null>(null);
   const [size, setSize] = useState<Size | null>(null);

   // The board's size: the window starts at the frame's size, within it.
   useLayoutEffect(() => {
      const el = host.current;
      if (!el) return;
      const measure = () => setSpace({ w: el.clientWidth, h: el.clientHeight });
      measure();
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
   }, []);
   const max = space
      ? {
           w: Math.max(MIN.w, space.w - MARGIN * 2),
           h: Math.max(MIN.h, space.h - MARGIN * 2 - HEAD),
        }
      : null;
   const body = size ?? (max && { w: Math.min(frame.w, max.w), h: Math.min(frame.h, max.h) });

   // A press on the board outside the window closes it (not on the toolbar or style panel).
   useEffect(() => {
      const down = (e: PointerEvent) => {
         const t = e.target as Element;
         if (!t.closest?.(".harness-canvas") || t.closest(".cv-frame-overlay, .cv-ui")) return;
         board.closeFrame();
      };
      window.addEventListener("pointerdown", down, true);
      return () => window.removeEventListener("pointerdown", down, true);
   }, [board]);

   const startResize = (e: ReactPointerEvent) => {
      if (!body || !max) return;
      e.preventDefault();
      e.stopPropagation();
      const x0 = e.clientX;
      const y0 = e.clientY;
      const b0 = body;
      const move = (ev: PointerEvent) =>
         setSize({
            w: Math.min(max.w, Math.max(MIN.w, b0.w + (ev.clientX - x0) * 2)),
            h: Math.min(max.h, Math.max(MIN.h, b0.h + (ev.clientY - y0) * 2)),
         });
      const up = () => {
         window.removeEventListener("pointermove", move);
         window.removeEventListener("pointerup", up);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
   };

   return (
      <div ref={host} className="pointer-events-none absolute inset-0 z-20">
         <div className="absolute inset-0 bg-black/30" />
         {body && (
            <div
               ref={root}
               role="dialog"
               aria-label={`Frame ${frame.name}`}
               tabIndex={-1}
               className="cv-frame-overlay harness-canvas pointer-events-auto absolute top-1/2 left-1/2 flex -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border bg-card shadow-overlay outline-none"
               style={{ width: body.w }}
               onPointerDownCapture={(e) => {
                  // Keys go to the board (`useBoardKeys`) while the user works in the window.
                  const r = root.current;
                  if (r && e.target instanceof Node && !r.contains(document.activeElement))
                     r.focus({ preventScroll: true });
               }}
            >
               <ReactFlowProvider>
                  <Header board={board} frame={frame} />
                  <div className="relative bg-background" style={{ height: body.h }}>
                     <OverlayFlow board={board} frame={frame} fit={body} />
                     <button
                        type="button"
                        aria-label="Resize window"
                        className="absolute right-0 bottom-0 z-10 size-4 cursor-nwse-resize text-muted-foreground"
                        onPointerDown={startResize}
                     >
                        <svg viewBox="0 0 16 16" className="size-4" aria-hidden>
                           <path
                              d="M14 6L6 14M14 10L10 14"
                              stroke="currentColor"
                              strokeWidth={1.5}
                              strokeLinecap="round"
                           />
                        </svg>
                     </button>
                  </div>
               </ReactFlowProvider>
            </div>
         )}
      </div>
   );
}

function Header({ board, frame }: { board: Board; frame: FrameElement }) {
   const zoom = useViewportStore((s) => s.transform[2]);
   return (
      <div
         className="flex shrink-0 items-center gap-2 border-b pr-2 pl-3.5 select-none"
         style={{ height: HEAD }}
      >
         <Frame className="size-4 text-muted-foreground" />
         <span className="truncate text-[13px] font-semibold select-text">{frame.name}</span>
         <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {frame.w} × {frame.h} · {Math.round(zoom * 100)}%
         </span>
         <span className="flex-1" />
         <Button size="sm" variant="outline" onClick={() => board.setCollapsed(frame.id, false)}>
            Expand on board
         </Button>
         <Button
            size="icon"
            variant="ghost"
            aria-label="Close"
            className="size-7"
            onClick={board.closeFrame}
         >
            <X />
         </Button>
      </div>
   );
}

/** The frame's members on their own React Flow, the camera on the frame's box. */
function OverlayFlow({ board, frame, fit }: { board: Board; frame: FrameElement; fit: Size }) {
   const doc = useDoc(board);
   const selection = useUi(board.ui, (s) => s.selection);
   const editingId = useUi(board.ui, (s) => s.editing?.id ?? null);
   const toFlow = useMemo(createFlowMapper, []);
   const { nodes, edges } = useMemo(
      () => toFlow(doc, selection, editingId, { only: frame.id }),
      [toFlow, doc, selection, editingId, frame.id],
   );
   const fold = useMemo(() => ({ open: frame.id }), [frame.id]);
   // At 100%, smaller when the window is smaller than the frame; the frame's box centered.
   const [initial] = useState(() => {
      const zoom = Math.min(1, fit.w / Math.max(1, frame.w), fit.h / Math.max(1, frame.h));
      return {
         x: -frame.x * zoom + (fit.w - frame.w * zoom) / 2,
         y: -frame.y * zoom + (fit.h - frame.h * zoom) / 2,
         zoom,
      };
   });
   const gesture = () => board.ui.set({ gesture: newGestureKey("drag") });
   const endGesture = () => board.ui.set({ gesture: null });
   return (
      <FoldContext.Provider value={fold}>
         <ContextMenu>
            <ContextMenuTrigger asChild>
               <div
                  className={cn("harness-canvas h-full w-full")}
                  onContextMenu={(e) => onBoardContextMenu(board, e)}
               >
                  <ReactFlow<FlowNode, FlowEdge>
                     nodes={nodes}
                     edges={edges}
                     nodeTypes={nodeTypes}
                     edgeTypes={edgeTypes}
                     onNodesChange={(ch) => applyNodeChanges(board, ch)}
                     onEdgesChange={(ch) => applyEdgeChanges(board, ch)}
                     onNodeDragStart={gesture}
                     onSelectionDragStart={gesture}
                     onNodeDragStop={endGesture}
                     onSelectionDragStop={endGesture}
                     onNodeDoubleClick={(e, n) => {
                        if (e.metaKey || e.ctrlKey) return;
                        if (board.drillIn(ownerOf(n.id))) return;
                        const el = n.data.el;
                        if (el.type === "file") board.openFile(n.id);
                        else if (el.type === "link") board.openLink(n.id);
                        else board.startEditing(ownerOf(n.id));
                     }}
                     onEdgeDoubleClick={(e, edge) => {
                        if (e.metaKey || e.ctrlKey || board.drillIn(edge.id)) return;
                        board.startEditing(edge.id);
                     }}
                     proOptions={{ hideAttribution: true }}
                     zIndexMode="manual"
                     minZoom={0.1}
                     maxZoom={8}
                     defaultViewport={initial}
                     panOnScroll
                     zoomOnScroll={false}
                     zoomOnPinch
                     zoomActivationKeyCode="Meta"
                     zoomOnDoubleClick={false}
                     panActivationKeyCode="Space"
                     panOnDrag={[1]}
                     selectionOnDrag
                     selectionMode={SelectionMode.Partial}
                     selectionKeyCode={null}
                     multiSelectionKeyCode="Shift"
                     deleteKeyCode={null}
                     nodesConnectable={false}
                     connectionMode={ConnectionMode.Loose}
                     edgesReconnectable={false}
                     nodeDragThreshold={2}
                     paneDragThreshold={2}
                     autoPanOnNodeFocus={false}
                     nodesFocusable={false}
                     edgesFocusable={false}
                     disableKeyboardA11y
                  >
                     <ViewportPortal>
                        <div
                           className="pointer-events-none absolute rounded-lg border border-dashed border-muted-foreground/40"
                           style={{ left: frame.x, top: frame.y, width: frame.w, height: frame.h }}
                        />
                     </ViewportPortal>
                  </ReactFlow>
               </div>
            </ContextMenuTrigger>
            <ElementMenu board={board} />
         </ContextMenu>
      </FoldContext.Provider>
   );
}
