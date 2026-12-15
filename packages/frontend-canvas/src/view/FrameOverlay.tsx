import { Button, ContextMenu, ContextMenuTrigger, Portal, Tooltip } from "@harness/ui";
import {
   Background,
   BackgroundVariant,
   ConnectionMode,
   ReactFlow,
   ReactFlowProvider,
   SelectionMode,
   useViewportStore,
} from "@xyflow/react";
import { ChevronRight, Frame, X } from "lucide-react";
import {
   type MouseEvent as ReactMouseEvent,
   useCallback,
   useEffect,
   useLayoutEffect,
   useMemo,
   useRef,
   useState,
} from "react";
import { type Board, newGestureKey, useDoc } from "../board/board";
import { activeSnap, useBoardOptions } from "../board/boardOptions";
import { SUBCANVAS_BAR, SUBCANVAS_INSET } from "../board/chrome";
import { depEdges } from "../board/deps";
import { createFlowMapper, type FlowEdge, type FlowNode, ownerOf } from "../board/flow";
import { applyEdgeChanges, applyNodeChanges } from "../board/flowChanges";
import { FoldContext } from "../board/fold";
import { useBoardTasks } from "../board/tasks";
import { useUi } from "../board/uiState";
import { useDocSelect } from "../board/useDocSelect";
import { descendantEls, isContent } from "../doc/frames";
import { showsAsChip } from "../doc/link";
import type { CanvasDoc, FrameElement } from "../doc/schema";
import { BoardBackground } from "./BoardBackground";
import { ElementMenu, onBoardContextMenu } from "./ElementMenu";
import { editsOnDoubleClick, onEdgeClick } from "./edgeClicks";
import { GroupBoxes } from "./GroupBoxes";
import { LinkToolbar } from "./LinkToolbar";
import { Minimap } from "./Minimap";
import { edgeTypes, nodeTypes } from "./nodeTypes";
import { useBoardCamera } from "./useBoardCamera";
import { useBoardDrop } from "./useBoardDrop";
import { GesturePreview, useBoardGestures } from "./useBoardGestures";
import { useCameraTarget } from "./useCameraTarget";
import { useLinearLines } from "./useLinearLines";
import { ZoomBar } from "./ZoomBar";

/**
 * Where an open subcanvas draws, in the board (`BoardView`): its window, and its zoom bar and
 * minimap in place of the board's.
 */
export type OverlaySlots = {
   window: HTMLElement | null;
   zoom: HTMLElement | null;
   minimap: HTMLElement | null;
};

/**
 * The open subcanvas (`ui.openFrame`, a collapsed frame): a window over the board, a fixed inset
 * from its sides, with its own infinite space and camera. Its members show at their board
 * coordinates; the camera is kept relative to the frame (`useBoardCamera`). The same `Board` drives
 * it (selection, style panel, undo, the element menu, keys). Escape, the close button, "Board" in
 * the bar or a press on the dimmed board around it closes it.
 */
export function FrameOverlay({
   board,
   sessionId,
   slots,
}: {
   board: Board;
   sessionId: string;
   slots: OverlaySlots;
}) {
   const openId = useUi(board.ui, (s) => s.openFrame);
   const doc = useDoc(board);
   const frame = openId ? doc.elements.find((e) => e.id === openId) : undefined;
   const live = frame?.type === "frame" && frame.collapsed ? frame : null;

   // The frame went away or was expanded (undo, the Agent): close.
   useEffect(() => {
      if (openId && !live) board.ui.set({ openFrame: null });
   }, [board, openId, live]);

   if (!live) return null;
   return (
      <SubcanvasWindow
         key={live.id}
         board={board}
         sessionId={sessionId}
         frame={live}
         slots={slots}
      />
   );
}

function SubcanvasWindow({
   board,
   sessionId,
   frame,
   slots,
}: {
   board: Board;
   sessionId: string;
   frame: FrameElement;
   slots: OverlaySlots;
}) {
   // Drawn in the board's slots, under its toolbar and panels (and under the Master Chat), but a
   // sibling of the board in React: the board's own handlers do not get the subcanvas's events.
   return (
      <ReactFlowProvider>
         <Portal container={slots.window}>
            <div className="pointer-events-none absolute inset-0 z-[11]">
               <Scrim board={board} />
               <div
                  role="dialog"
                  aria-label={`Subcanvas ${frame.name}`}
                  className="cv-frame-overlay harness-canvas pointer-events-auto absolute outline-none"
                  style={{
                     left: SUBCANVAS_INSET.x,
                     right: `calc(${SUBCANVAS_INSET.x}px + var(--cv-chat-right, 0px))`,
                     top: SUBCANVAS_INSET.top,
                     bottom: SUBCANVAS_INSET.bottom,
                  }}
               >
                  <Bar board={board} frame={frame} />
                  <div className="cv-frame-overlay-box absolute inset-0 overflow-hidden">
                     <SubcanvasFlow board={board} sessionId={sessionId} frame={frame} />
                  </div>
               </div>
            </div>
         </Portal>
         <Portal container={slots.zoom}>
            <ZoomBar />
         </Portal>
         <Portal container={slots.minimap}>
            <Minimap />
         </Portal>
      </ReactFlowProvider>
   );
}

/**
 * The dimmed board around the window. A press closes the subcanvas; the wheel and drops do nothing
 * here (the board behind does not move or take them).
 */
function Scrim({ board }: { board: Board }) {
   const ref = useRef<HTMLDivElement>(null);
   useEffect(() => {
      const el = ref.current;
      if (!el) return;
      // Not passive, so it can stop a pinch from zooming the page.
      const wheel = (e: WheelEvent) => e.preventDefault();
      el.addEventListener("wheel", wheel, { passive: false });
      return () => el.removeEventListener("wheel", wheel);
   }, []);
   return (
      <div
         ref={ref}
         aria-hidden
         className="pointer-events-auto absolute inset-0 bg-black/40"
         onPointerDown={(e) => {
            // Only closes: with a drawing tool picked it would also draw on the board.
            e.preventDefault();
            e.stopPropagation();
            board.closeFrame();
         }}
         onContextMenu={(e) => e.preventDefault()}
         onDragOver={(e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = "none";
         }}
         onDrop={(e) => e.preventDefault()}
      />
   );
}

/** The bar above the window: Board › the subcanvas's name and member count, and close. */
function Bar({ board, frame }: { board: Board; frame: FrameElement }) {
   const count = useDocSelect(
      board,
      useCallback(
         (doc: CanvasDoc) => descendantEls(doc, frame.id).filter(isContent).length,
         [frame.id],
      ),
   );
   return (
      <div
         className="pointer-events-none absolute bottom-full left-0 flex w-full items-end gap-2 pb-1.5 select-none"
         style={{ height: SUBCANVAS_BAR }}
      >
         <div className="pointer-events-auto flex min-w-0 items-center gap-1 rounded-md bg-background/90 px-1 py-0.5 shadow-sm">
            <Button
               size="sm"
               variant="ghost"
               className="h-5 rounded px-1 text-[13px] font-normal text-muted-foreground"
               onClick={board.closeFrame}
            >
               Board
            </Button>
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
            <Frame className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="max-w-80 truncate text-[13px] font-medium">{frame.name}</span>
            <span
               className="shrink-0 rounded bg-muted px-1 text-xs text-muted-foreground tabular-nums"
               title={`${count} ${count === 1 ? "element" : "elements"}`}
            >
               {count}
            </span>
         </div>
         {/* Left, next to the name: the style panel covers the window's top right. Same height as the name. */}
         <div className="pointer-events-auto flex items-center rounded-md bg-background/90 px-0.5 py-0.5 shadow-sm">
            <Tooltip content="Close" shortcut={["Esc"]}>
               <Button
                  size="icon"
                  variant="ghost"
                  aria-label="Close"
                  className="size-5 rounded"
                  onClick={board.closeFrame}
               >
                  <X className="size-3.5" />
               </Button>
            </Tooltip>
         </div>
      </div>
   );
}

const PRO_OPTIONS = { hideAttribution: true };
const ORIGIN = { x: 0, y: 0, zoom: 1 };
/** Pan with the middle button (the hand tool pans with any). */
const MIDDLE_BUTTON = [1];

/**
 * The subcanvas's members on their own React Flow: pan and zoom like the board, with its own camera
 * (`useBoardCamera`), registered with the board (`useCameraTarget`).
 */
function SubcanvasFlow({
   board,
   sessionId,
   frame,
}: {
   board: Board;
   sessionId: string;
   frame: FrameElement;
}) {
   const doc = useDoc(board);
   const selection = useUi(board.ui, (s) => s.selection);
   const editingId = useUi(board.ui, (s) => s.editing?.id ?? null);
   const toFlow = useMemo(createFlowMapper, []);
   // Dependency Lines between the subcanvas's task cards, and Linear lines, as on the board.
   const tasks = useBoardTasks().byId;
   const options = useBoardOptions();
   const depLines = useMemo(
      () => (tasks && options.taskLinks ? depEdges(doc, tasks) : []),
      [doc, tasks, options.taskLinks],
   );
   const linearLines = useLinearLines(doc, options.taskLinks);
   const { nodes, edges } = useMemo(
      () => toFlow(doc, selection, editingId, { only: frame.id, depLines, linearLines }),
      [toFlow, doc, selection, editingId, frame.id, depLines, linearLines],
   );
   const fold = useMemo(() => ({ open: frame.id }), [frame.id]);
   const gesture = () => board.ui.set({ gesture: newGestureKey("drag") });
   const endGesture = () => board.ui.set({ gesture: null });
   // Dragged elements join or leave the frames in the subcanvas by where they landed (`Board.refit`).
   const endDrag = (ns: FlowNode[]) => {
      board.refit(
         ns.map((n) => ownerOf(n.id)),
         board.ui.get().gesture ?? undefined,
      );
      endGesture();
   };
   // Drawing tools, double-click for a text, and dropped files and links work as on the board;
   // what they make goes in the subcanvas (`Board.apply`). Keys go to the board (`useBoardKeys`)
   // once the user presses in here.
   const wrap = useRef<HTMLDivElement>(null);
   // Over React Flow: the link toolbar is drawn there (`LinkToolbar`).
   const [uiLayer, setUiLayer] = useState<HTMLDivElement | null>(null);
   const tool = useUi(board.ui, (s) => s.tool);
   const space = useUi(board.ui, (s) => s.space);
   const shift = useUi(board.ui, (s) => s.shift);
   const { onPointerDownCapture, onMouseDownCapture, onDoubleClick, cursor, preview } =
      useBoardGestures(board, wrap, tool, space, fold);
   const isSelect = tool === "select" && !space;
   // Files dragged over the subcanvas: an outline in it.
   const [fileOver, setFileOver] = useState(false);
   const { onDragOver, onDragLeave, onDrop } = useBoardDrop(board, wrap, {
      setOver: setFileOver,
      frame: frame.id,
   });
   useCameraTarget(board, wrap, frame.id);
   // Side chat pins inside the window (`SideChats`) follow this view.
   const transform = useViewportStore((s) => s.transform);
   useLayoutEffect(
      () => board.subView.set({ frame: frame.id, transform }),
      [board, frame.id, transform],
   );
   useEffect(() => () => board.subView.set(null), [board]);
   const { initial, onInit, onMoveEnd } = useBoardCamera(board, sessionId, frame);
   const rect = preview ? wrap.current?.getBoundingClientRect() : undefined;
   const onNodeDoubleClick = (e: ReactMouseEvent, n: FlowNode) => {
      if (e.metaKey || e.ctrlKey) return;
      if (board.drillIn(ownerOf(n.id))) return;
      const el = n.data.el;
      if (el.type === "file") board.openFile(n.id);
      // A chip's text is edited in place; a card does nothing (⌘-click opens a link).
      else if (el.type === "link") {
         if (showsAsChip(el)) board.startEditing(n.id);
      } else if (el.type === "task") board.openTaskCard(n.id);
      else board.startEditing(ownerOf(n.id));
   };
   return (
      <FoldContext.Provider value={fold}>
         <ContextMenu>
            <ContextMenuTrigger asChild>
               <div
                  ref={wrap}
                  tabIndex={-1}
                  className="harness-canvas relative h-full w-full bg-background outline-none"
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
                     onNodesChange={(ch) => applyNodeChanges(board, ch, activeSnap())}
                     onEdgesChange={(ch) => applyEdgeChanges(board, ch)}
                     onNodeDragStart={gesture}
                     onSelectionDragStart={gesture}
                     onNodeDragStop={(_e, _n, ns) => endDrag(ns)}
                     onSelectionDragStop={(_e, ns) => endDrag(ns)}
                     onNodeDoubleClick={onNodeDoubleClick}
                     onEdgeClick={(_e, edge) => onEdgeClick(board, edge)}
                     onPaneClick={() => board.selectDepLine(null)}
                     onEdgeDoubleClick={(e, edge) => {
                        if (e.metaKey || e.ctrlKey || !editsOnDoubleClick(edge)) return;
                        if (board.drillIn(edge.id)) return;
                        board.startEditing(edge.id);
                     }}
                     onInit={onInit}
                     onMoveEnd={onMoveEnd}
                     proOptions={PRO_OPTIONS}
                     zIndexMode="manual"
                     minZoom={0.1}
                     maxZoom={8}
                     defaultViewport={initial ?? ORIGIN}
                     // Navigation like the board: wheel pans, pinch or Cmd+wheel zooms, Space+drag pans.
                     panOnScroll={options.wheel === "pan"}
                     zoomOnScroll={options.wheel === "zoom"}
                     zoomOnPinch
                     zoomActivationKeyCode="Meta"
                     zoomOnDoubleClick={false}
                     panActivationKeyCode="Space"
                     panOnDrag={tool === "hand" ? true : MIDDLE_BUTTON}
                     selectionOnDrag={isSelect}
                     selectionMode={SelectionMode.Partial}
                     selectionKeyCode={null}
                     multiSelectionKeyCode="Shift"
                     deleteKeyCode={null}
                     elementsSelectable={isSelect}
                     nodesDraggable={isSelect}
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
                     {options.background === "blank" ? (
                        <Background
                           variant={BackgroundVariant.Dots}
                           gap={20}
                           size={1}
                           color="color-mix(in oklab, var(--foreground) 14%, transparent)"
                        />
                     ) : (
                        <BoardBackground />
                     )}
                     <GroupBoxes board={board} />
                     <LinkToolbar board={board} layer={uiLayer} />
                  </ReactFlow>
                  <div ref={setUiLayer} className="cv-ui pointer-events-none absolute inset-0" />
                  {preview && rect && (
                     <GesturePreview g={preview} ox={rect.left} oy={rect.top} shift={shift} />
                  )}
                  {fileOver && (
                     <div className="pointer-events-none absolute inset-1.5 grid place-items-center rounded-md border-2 border-dashed border-[var(--cv-sel)] bg-[var(--cv-sel)]/5">
                        <span className="rounded-md bg-card px-3 py-1.5 text-sm shadow-overlay">
                           Drop to add to the subcanvas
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
