import { Button, ContextMenu, ContextMenuTrigger, cn, Portal } from "@harness/ui";
import { ConnectionMode, ReactFlow, ReactFlowProvider, SelectionMode } from "@xyflow/react";
import { Frame, Maximize2, X } from "lucide-react";
import {
   type CSSProperties,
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
import { useBoardDrop } from "./useBoardDrop";
import { GesturePreview, useBoardGestures } from "./useBoardGestures";

/** Room kept around the frame inside the board when it opens, px. */
const MARGIN = 32;
/** Height of the bar above the frame (name, size, buttons), px. */
const BAR = 32;
/** The smallest a frame gets in the overlay, canvas px. */
const MIN = { w: 80, h: 60 };

/** Where the frame sits over the board: its top-left corner (px in the board) and its zoom. */
type Place = { x: number; y: number; zoom: number };
/** A resize in progress, canvas px: how far the left and top edges moved out, and the size. */
type Draft = { left: number; top: number; w: number; h: number };
/** A resize handle: the edges it moves (-1 left or top, 1 right or bottom, 0 none). */
type Dir = { x: -1 | 0 | 1; y: -1 | 0 | 1 };

const HANDLES: { dir: Dir; cursor: string }[] = [
   { dir: { x: -1, y: -1 }, cursor: "nwse-resize" },
   { dir: { x: 0, y: -1 }, cursor: "ns-resize" },
   { dir: { x: 1, y: -1 }, cursor: "nesw-resize" },
   { dir: { x: 1, y: 0 }, cursor: "ew-resize" },
   { dir: { x: 1, y: 1 }, cursor: "nwse-resize" },
   { dir: { x: 0, y: 1 }, cursor: "ns-resize" },
   { dir: { x: -1, y: 1 }, cursor: "nesw-resize" },
   { dir: { x: -1, y: 0 }, cursor: "ew-resize" },
];

/**
 * A collapsed frame shown over the board (`ui.openFrame`): the frame itself at its own size, at
 * 100% (smaller when the board is), with a live board of its members. The same `Board` drives it
 * (selection, style panel, undo, the element menu, keys). Drag the bar to move it; the edges and
 * corners resize the frame (`board.resizeFrame`). Escape, the close button or a press on the board
 * outside closes it.
 */
export function FrameOverlay({ board, slot }: { board: Board; slot: HTMLElement | null }) {
   const openId = useUi(board.ui, (s) => s.openFrame);
   const doc = useDoc(board);
   const frame = openId ? doc.elements.find((e) => e.id === openId) : undefined;
   const live = frame?.type === "frame" && frame.collapsed ? frame : null;

   // The frame went away or was expanded (undo, the Agent): close.
   useEffect(() => {
      if (openId && !live) board.ui.set({ openFrame: null });
   }, [board, openId, live]);

   if (!live) return null;
   // Drawn in `slot`, inside the board under its toolbar and panels (and under the Master Chat), but
   // a sibling of the board in React: the board's own handlers do not get the overlay's events.
   return (
      <Portal container={slot}>
         <OverlayWindow key={live.id} board={board} frame={live} />
      </Portal>
   );
}

/**
 * A pointer drag: calls `move` with the distance from the press (px), then `end`. A cancelled
 * pointer (the system took it) calls `cancel` instead of `end`.
 */
export function drag(
   e: ReactPointerEvent,
   move: (dx: number, dy: number) => void,
   end?: () => void,
   cancel?: () => void,
) {
   e.preventDefault();
   e.stopPropagation();
   const x0 = e.clientX;
   const y0 = e.clientY;
   const onMove = (ev: PointerEvent) => move(ev.clientX - x0, ev.clientY - y0);
   const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
   };
   const onUp = () => {
      stop();
      end?.();
   };
   const onCancel = () => {
      stop();
      cancel?.();
   };
   window.addEventListener("pointermove", onMove);
   window.addEventListener("pointerup", onUp);
   window.addEventListener("pointercancel", onCancel);
}

function OverlayWindow({ board, frame }: { board: Board; frame: FrameElement }) {
   const host = useRef<HTMLDivElement>(null);
   const [place, setPlace] = useState<Place | null>(null);
   const [draft, setDraft] = useState<Draft | null>(null);

   // It opens centered in the board, at 100% or smaller so it fits. Only when it opens: later
   // size changes come from the user's resize.
   // biome-ignore lint/correctness/useExhaustiveDependencies: measured once, when it opens
   useLayoutEffect(() => {
      const el = host.current;
      if (!el) return;
      const sw = el.clientWidth;
      const sh = el.clientHeight;
      const zoom = Math.min(
         1,
         (sw - MARGIN * 2) / Math.max(1, frame.w),
         (sh - MARGIN * 2 - BAR) / Math.max(1, frame.h),
      );
      setPlace({
         x: Math.round((sw - frame.w * zoom) / 2),
         y: Math.round((sh - frame.h * zoom + BAR) / 2),
         zoom: Math.max(0.1, zoom),
      });
   }, []);

   // A press on the board outside the frame closes it (not on the toolbar or style panel).
   useEffect(() => {
      const down = (e: PointerEvent) => {
         const t = e.target as Element;
         if (!t.closest?.(".harness-canvas") || t.closest(".cv-frame-overlay, .cv-ui")) return;
         board.closeFrame();
         // Only closes: with a drawing tool picked it would also draw on the board.
         e.stopPropagation();
         e.preventDefault();
      };
      window.addEventListener("pointerdown", down, true);
      return () => window.removeEventListener("pointerdown", down, true);
   }, [board]);

   if (!place) return <div ref={host} className="pointer-events-none absolute inset-0 z-[11]" />;
   const { zoom } = place;
   const box: Draft = draft ?? { left: 0, top: 0, w: frame.w, h: frame.h };

   const startMove = (e: ReactPointerEvent) => {
      if ((e.target as Element).closest("button")) return;
      const p0 = place;
      drag(
         e,
         (dx, dy) => setPlace({ ...p0, x: p0.x + dx, y: p0.y + dy }),
         undefined,
         () => setPlace(p0),
      );
   };

   const startResize = (dir: Dir) => (e: ReactPointerEvent) => {
      let last: Draft = { left: 0, top: 0, w: frame.w, h: frame.h };
      drag(
         e,
         (dx, dy) => {
            // Canvas px, whole numbers; an edge stops at the smallest size.
            const cx = Math.round(dx / zoom);
            const cy = Math.round(dy / zoom);
            const w = Math.max(MIN.w, frame.w + dir.x * cx);
            const h = Math.max(MIN.h, frame.h + dir.y * cy);
            last = {
               w,
               h,
               left: dir.x < 0 ? w - frame.w : 0,
               top: dir.y < 0 ? h - frame.h : 0,
            };
            setDraft(last);
         },
         () => {
            setDraft(null);
            // The window's top-left follows the left and top edges.
            setPlace((p) => p && { ...p, x: p.x - last.left * zoom, y: p.y - last.top * zoom });
            board.resizeFrame(frame.id, last);
         },
         () => setDraft(null),
      );
   };

   return (
      <div ref={host} className="pointer-events-none absolute inset-0 z-[11]">
         <div className="absolute inset-0 bg-black/20" />
         <div
            role="dialog"
            aria-label={`Frame ${frame.name}`}
            className="cv-frame-overlay harness-canvas pointer-events-auto absolute outline-none"
            style={{
               left: place.x - box.left * zoom,
               top: place.y - box.top * zoom,
               width: box.w * zoom,
               height: box.h * zoom,
            }}
         >
            <ReactFlowProvider>
               <Bar board={board} frame={frame} size={box} zoom={zoom} onPointerDown={startMove} />
               <div className="cv-frame-overlay-box absolute inset-0 overflow-hidden">
                  <OverlayFlow board={board} frame={frame} zoom={zoom} draft={box} />
               </div>
            </ReactFlowProvider>
            {HANDLES.map(({ dir, cursor }) => (
               <div
                  key={`${dir.x},${dir.y}`}
                  aria-hidden
                  className={cn("cv-frame-overlay-handle absolute", dir.x && dir.y && "is-corner")}
                  data-dir={`${dir.x},${dir.y}`}
                  style={handleStyle(dir, cursor)}
                  onPointerDown={startResize(dir)}
               />
            ))}
         </div>
      </div>
   );
}

/** Size of a resize handle's hit area across the edge, px. */
const GRIP = 10;

/** Where a resize handle sits: a strip along an edge, or a square on a corner. */
function handleStyle(dir: Dir, cursor: string): CSSProperties {
   const s: CSSProperties = { cursor };
   const along = (
      d: number,
      start: "left" | "top",
      end: "right" | "bottom",
      size: "width" | "height",
   ) => {
      if (d < 0) s[start] = -GRIP / 2;
      else if (d > 0) s[end] = -GRIP / 2;
      else {
         s[start] = GRIP;
         s[end] = GRIP;
      }
      if (d) s[size] = GRIP;
   };
   along(dir.x, "left", "right", "width");
   along(dir.y, "top", "bottom", "height");
   return s;
}

/** The bar above the frame: its name and size, and the buttons. A drag on it moves the frame. */
function Bar({
   board,
   frame,
   size,
   zoom,
   onPointerDown,
}: {
   board: Board;
   frame: FrameElement;
   size: Draft;
   zoom: number;
   onPointerDown: (e: ReactPointerEvent) => void;
}) {
   return (
      <div
         className="absolute bottom-full left-0 flex w-full min-w-max cursor-grab items-end gap-2 pb-1.5 select-none active:cursor-grabbing"
         style={{ height: BAR }}
         onPointerDown={onPointerDown}
      >
         <div className="flex min-w-0 items-center gap-1.5 rounded-md bg-background/90 px-1.5 py-0.5 shadow-sm">
            <Frame className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="max-w-80 truncate text-[13px] font-medium">{frame.name}</span>
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
               {size.w} × {size.h}
               {zoom < 1 && ` · ${Math.round(zoom * 100)}%`}
            </span>
         </div>
         <span className="flex-1" />
         <div className="flex items-center gap-0.5 rounded-md bg-background/90 p-0.5 shadow-sm">
            <Button
               size="icon"
               variant="ghost"
               aria-label="Expand on board"
               title="Expand on board"
               className="size-6"
               onClick={() => board.setCollapsed(frame.id, false)}
            >
               <Maximize2 className="size-3.5" />
            </Button>
            <Button
               size="icon"
               variant="ghost"
               aria-label="Close"
               title="Close (Esc)"
               className="size-6"
               onClick={board.closeFrame}
            >
               <X className="size-3.5" />
            </Button>
         </div>
      </div>
   );
}

/**
 * The frame's members on their own React Flow. The camera is fixed on the frame's box (no pan or
 * zoom): the window is the frame. While a resize moves the left or top edge out, the camera starts
 * that much further left or up, so the members stay where they are on screen.
 */
function OverlayFlow({
   board,
   frame,
   zoom,
   draft,
}: {
   board: Board;
   frame: FrameElement;
   zoom: number;
   draft: Draft;
}) {
   const doc = useDoc(board);
   const selection = useUi(board.ui, (s) => s.selection);
   const editingId = useUi(board.ui, (s) => s.editing?.id ?? null);
   const toFlow = useMemo(createFlowMapper, []);
   const { nodes, edges } = useMemo(
      () => toFlow(doc, selection, editingId, { only: frame.id }),
      [toFlow, doc, selection, editingId, frame.id],
   );
   const fold = useMemo(() => ({ open: frame.id }), [frame.id]);
   const viewport = useMemo(
      () => ({ x: -(frame.x - draft.left) * zoom, y: -(frame.y - draft.top) * zoom, zoom }),
      [frame.x, frame.y, draft.left, draft.top, zoom],
   );
   const gesture = () => board.ui.set({ gesture: newGestureKey("drag") });
   const endGesture = () => board.ui.set({ gesture: null });
   // Drawing tools, double-click for a text, and dropped files and links work as on the board;
   // what they make goes in the frame (`Board.apply`). Keys go to the board (`useBoardKeys`) once
   // the user presses in here.
   const wrap = useRef<HTMLDivElement>(null);
   const tool = useUi(board.ui, (s) => s.tool);
   const space = useUi(board.ui, (s) => s.space);
   const shift = useUi(board.ui, (s) => s.shift);
   const { onPointerDownCapture, onMouseDownCapture, onDoubleClick, cursor, preview } =
      useBoardGestures(board, wrap, tool, space, fold);
   const isSelect = tool === "select" && !space;
   // Files dragged over the frame: an outline in it (the board's own shows for the board outside).
   const [fileOver, setFileOver] = useState(false);
   const { onDragOver, onDragLeave, onDrop } = useBoardDrop(board, wrap, setFileOver);
   const rect = wrap.current?.getBoundingClientRect();
   return (
      <FoldContext.Provider value={fold}>
         <ContextMenu>
            <ContextMenuTrigger asChild>
               <div
                  ref={wrap}
                  tabIndex={-1}
                  className="harness-canvas relative h-full w-full outline-none"
                  style={{ cursor }}
                  onPointerDownCapture={onPointerDownCapture}
                  onMouseDownCapture={onMouseDownCapture}
                  onDoubleClick={onDoubleClick}
                  onContextMenu={(e) => onBoardContextMenu(board, e)}
                  onDragOver={onDragOver}
                  onDragLeave={onDragLeave}
                  onDrop={onDrop}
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
                     viewport={viewport}
                     panOnScroll={false}
                     zoomOnScroll={false}
                     zoomOnPinch={false}
                     zoomOnDoubleClick={false}
                     panActivationKeyCode={null}
                     zoomActivationKeyCode={null}
                     panOnDrag={false}
                     autoPanOnNodeDrag={false}
                     autoPanOnSelection={false}
                     selectionOnDrag={isSelect}
                     elementsSelectable={isSelect}
                     nodesDraggable={isSelect}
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
                  />
                  {preview && rect && (
                     <GesturePreview g={preview} ox={rect.left} oy={rect.top} shift={shift} />
                  )}
                  {fileOver && (
                     <div className="pointer-events-none absolute inset-1.5 grid place-items-center rounded-md border-2 border-dashed border-[var(--cv-sel)] bg-[var(--cv-sel)]/5">
                        <span className="rounded-md bg-card px-3 py-1.5 text-sm shadow-overlay">
                           Drop to add to the frame
                        </span>
                     </div>
                  )}
               </div>
            </ContextMenuTrigger>
            <ElementMenu board={board} />
         </ContextMenu>
      </FoldContext.Provider>
   );
}
