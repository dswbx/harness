import "@xyflow/react/dist/base.css";
import "./canvas.css";
import { ContextMenu, ContextMenuTrigger } from "@harness/ui";
import {
   ConnectionMode,
   type EdgeChangeset,
   type NodeChangeset,
   ReactFlow,
   type ReactFlowInstance,
   ReactFlowProvider,
   SelectionMode,
   useReactFlow,
} from "@xyflow/react";
import {
   memo,
   type MouseEvent as ReactMouseEvent,
   type ReactNode,
   useCallback,
   useEffect,
   useLayoutEffect,
   useMemo,
   useRef,
   useState,
   useSyncExternalStore,
} from "react";
import { Board, BoardContext, newGestureKey } from "../board/board";
import { activeSnap, useBoardOptions } from "../board/boardOptions";
import { viewCenter } from "../board/camera";
import { depEdges } from "../board/deps";
import { createFlowMapper, type FlowEdge, type FlowNode, ownerOf } from "../board/flow";
import { applyEdgeChanges, applyNodeChanges } from "../board/flowChanges";
import { useBoardTasks } from "../board/tasks";
import { isPlaceTool, type PlaceTool, useUi } from "../board/uiState";
import { chatLayoutStore, frameOf, freeArea } from "../chat/layout";
import { CommentsButton, CommentsPanel } from "../comments/CommentsPanel";
import { commentsStore } from "../comments/search";
import { showsAsChip } from "../doc/link";
import { boxOf } from "../doc/schema";
import { Finder, FinderButton } from "../finder/Finder";
import { finderStore } from "../finder/search";
import type { CanvasStore } from "../store";
import { BoardBackground } from "./BoardBackground";
import { BoardOptionsMenu } from "./BoardOptionsMenu";
import { FileDropLayer, FlashStyle } from "./BoardOverlays";
import { ElementMenu, onBoardContextMenu } from "./ElementMenu";
import { editsOnDoubleClick, onEdgeClick } from "./edgeClicks";
import { BoardExport } from "./export/BoardExport";
import { FormatBar } from "./FormatBar";
import { FrameOverlay, type OverlaySlots } from "./FrameOverlay";
import { GroupBoxes } from "./GroupBoxes";
import { LinkToolbar } from "./LinkToolbar";
import { Minimap, MinimapButton } from "./Minimap";
import { seedMinimapOption } from "./minimapState";
import { edgeTypes, nodeTypes } from "./nodeTypes";
import { PlaceGhost } from "./PlaceGhost";
import { StylePanel } from "./StylePanel";
import { Toolbar } from "./Toolbar";
import { useBoardCamera } from "./useBoardCamera";
import { useBoardDrop } from "./useBoardDrop";
import { GesturePreview, useBoardGestures } from "./useBoardGestures";
import { useBoardKeys } from "./useBoardKeys";
import { useCameraTarget } from "./useCameraTarget";
import { useLinearLines } from "./useLinearLines";
import { useBoardVoice } from "./voice";
import { ZoomBar } from "./ZoomBar";

/**
 * The board of one Session: React Flow drawing the Canvas Document of `store`. `children` float over
 * it in screen space (the Master Chat), outside the board's own input handling, with the board
 * (`useBoard`) and React Flow (`useReactFlow`) in reach. `name`: the board's name (the Session's
 * title), for exported files.
 */
export function BoardView({
   sessionId,
   store,
   name,
   children,
}: {
   sessionId: string;
   store: CanvasStore;
   name?: string;
   children?: ReactNode;
}) {
   const board = useMemo(() => {
      const b = new Board(store);
      // The Finder or the comments panel as the user left it in this Session (one of the two).
      const finder = finderStore(sessionId).get().open;
      b.ui.set({ finder, comments: !finder && commentsStore(sessionId).get().open });
      return b;
   }, [store, sessionId]);
   useEffect(() => () => board.dispose(), [board]);
   // The minimap is a board option: seeded from this Session's old key before the first paint.
   useLayoutEffect(() => seedMinimapOption(sessionId), [sessionId]);
   // Where an open subcanvas (`FrameOverlay`) draws its window, zoom bar and minimap: in the board.
   const [windowSlot, setWindowSlot] = useState<HTMLElement | null>(null);
   const [zoomSlot, setZoomSlot] = useState<HTMLElement | null>(null);
   const [minimapSlot, setMinimapSlot] = useState<HTMLElement | null>(null);
   const slots = useMemo<OverlaySlots>(
      () => ({ window: windowSlot, zoom: zoomSlot, minimap: minimapSlot }),
      [windowSlot, zoomSlot, minimapSlot],
   );
   const slotRefs = useMemo(
      () => ({ window: setWindowSlot, zoom: setZoomSlot, minimap: setMinimapSlot }),
      [],
   );
   useEffect(() => board.watchAgent(), [board]);
   useEffect(() => board.watchNotices(), [board]);
   return (
      <BoardContext.Provider value={board}>
         <ReactFlowProvider>
            <BoardInner board={board} sessionId={sessionId} name={name} slots={slotRefs} />
            <FrameOverlay board={board} sessionId={sessionId} slots={slots} />
            {children}
         </ReactFlowProvider>
      </BoardContext.Provider>
   );
}

const BoardInner = memo(function BoardInner({
   board,
   sessionId,
   name,
   slots,
}: {
   board: Board;
   sessionId: string;
   name?: string;
   slots: { [K in keyof OverlaySlots]: (el: HTMLElement | null) => void };
}) {
   const snap = useSyncExternalStore(board.store.subscribe, board.store.getSnapshot);
   const doc = snap.doc;
   const selection = useUi(board.ui, (s) => s.selection);
   const editingId = useUi(board.ui, (s) => s.editing?.id ?? null);
   const tool = useUi(board.ui, (s) => s.tool);
   const space = useUi(board.ui, (s) => s.space);
   const shift = useUi(board.ui, (s) => s.shift);
   const marquee = useUi(board.ui, (s) => s.marquee);
   // An open subcanvas draws its own group boxes, line toolbar, zoom bar and minimap.
   const subcanvas = useUi(board.ui, (s) => s.openFrame !== null);
   const rf = useReactFlow<FlowNode, FlowEdge>();
   const wrap = useRef<HTMLDivElement>(null);
   // The `.cv-ui` layer: the link toolbar is drawn there, over React Flow.
   const [uiLayer, setUiLayer] = useState<HTMLDivElement | null>(null);
   // Voice actions and hotwords while a canvas recording runs (ADR 0047).
   useBoardVoice(board, wrap);
   const toFlow = useMemo(createFlowMapper, []);
   // Dependency Lines between task cards, from the live task list (ADR 0041).
   const boardTasks = useBoardTasks();
   const tasks = boardTasks.byId;
   // Dependency gestures and the line toolbar read the list from the board.
   useLayoutEffect(() => {
      board.tasks = boardTasks;
   }, [board, boardTasks]);
   const options = useBoardOptions();
   const depLines = useMemo(
      () => (tasks && options.taskLinks ? depEdges(doc, tasks) : []),
      [doc, tasks, options.taskLinks],
   );
   // Linear relation lines between Linear links, from the issue cache (ADR 0045).
   const linearLines = useLinearLines(doc, options.taskLinks);
   // The selected line is gone (removed, a card deleted, changed elsewhere): nothing is selected.
   useEffect(() => {
      const sel = board.ui.get().depLine;
      if (sel && !depLines.some((l) => l.id === sel)) board.selectDepLine(null);
   }, [board, depLines]);
   const { nodes, edges } = useMemo(
      () => toFlow(doc, selection, editingId, { marquee, depLines, linearLines }),
      [toFlow, doc, selection, editingId, marquee, depLines, linearLines],
   );
   // React Flow's handlers, made once per board: a new function is an option update for React Flow,
   // and BoardInner renders on every document change (each step of a drag).
   const flow = useFlowHandlers(board, rf);

   // The document changed (undo, a reload): drop selected ids that are gone.
   // biome-ignore lint/correctness/useExhaustiveDependencies: runs on document change
   useEffect(() => board.dropGone(), [board, doc]);

   // A place tool's key pressed again (or Enter) puts its element in the middle of the view on
   // screen: the open subcanvas's, else the board's (`Board.camera`).
   const center = useCallback(
      () => board.camera()?.center() ?? viewCenter(rf, wrap.current),
      [board, rf],
   );
   const placeRef = useRef<(tool: PlaceTool) => void>(() => {});
   placeRef.current = (tool) => board.placeAt(tool, center());
   const placeAtCenter = useMemo(() => (tool: PlaceTool) => placeRef.current(tool), []);

   // The board's camera. Cards placed off screen ("+N not on board", the task panel's Add to board,
   // a task already on the board) are revealed in the part of the board the Master Chat leaves free.
   const freeRoom = useCallback(
      (room: { w: number; h: number }) => {
         const chat = chatLayoutStore(sessionId).get();
         return freeArea(room, chat.minimized ? null : frameOf(chat, room));
      },
      [sessionId],
   );
   useCameraTarget(board, wrap, null, freeRoom);

   const { onPointerDownCapture, onMouseDownCapture, onDoubleClick, cursor, preview } =
      useBoardGestures(board, wrap, tool, space);
   useBoardKeys(board, wrap, placeAtCenter);
   const { onDragOver, onDragLeave, onDrop } = useBoardDrop(board, wrap);
   const { initial, onInit, onMoveEnd } = useBoardCamera(board, sessionId);

   const exportBoard = useCallback(() => board.exporter?.open({ whole: true }), [board]);

   const isSelect = tool === "select" && !space;
   // Read only while a shape is being drawn: a layout read on every render costs each drag step.
   const rect = preview ? wrap.current?.getBoundingClientRect() : undefined;

   return (
      <>
         <ContextMenu>
            <ContextMenuTrigger asChild>
               <div
                  ref={wrap}
                  tabIndex={-1}
                  className="harness-canvas relative h-full w-full overflow-hidden bg-background outline-none"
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
                     onNodesChange={flow.onNodesChange}
                     onEdgesChange={flow.onEdgesChange}
                     onNodeDragStart={flow.onDragStart}
                     onSelectionDragStart={flow.onDragStart}
                     onNodeDragStop={flow.onNodeDragStop}
                     onSelectionDragStop={flow.onSelectionDragStop}
                     onSelectionStart={flow.onSelectionStart}
                     onSelectionEnd={flow.onSelectionEnd}
                     onNodeDoubleClick={flow.onNodeDoubleClick}
                     onEdgeClick={flow.onEdgeClick}
                     onPaneClick={flow.onPaneClick}
                     onEdgeDoubleClick={flow.onEdgeDoubleClick}
                     onInit={onInit}
                     onMoveEnd={onMoveEnd}
                     proOptions={PRO_OPTIONS}
                     zIndexMode="manual"
                     minZoom={0.1}
                     maxZoom={8}
                     defaultViewport={initial ?? ORIGIN}
                     // Navigation like tldraw: wheel pans, pinch or Cmd+wheel zooms, Space+drag pans.
                     // The "Scroll wheel" option swaps the wheel to zoom.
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
                     {!subcanvas && <BoardBackground />}
                     {!subcanvas && <GroupBoxes board={board} />}
                     {!subcanvas && <LinkToolbar board={board} layer={uiLayer} />}
                  </ReactFlow>
                  {preview && rect && (
                     <GesturePreview g={preview} ox={rect.left} oy={rect.top} shift={shift} />
                  )}
                  {isPlaceTool(tool) && !space && !preview && (
                     <PlaceGhost board={board} wrap={wrap} tool={tool} />
                  )}
                  <FlashStyle board={board} />
                  <FileDropLayer board={board} />
                  {/* An open subcanvas's window (`FrameOverlay`), drawn here. Layers: side chat pins
                   z-10, the subcanvas z-11, the toolbar, style panel and zoom row z-12, the Master
                   Chat z-20, side chat and comment cards, the Finder and the comments panel z-30. */}
                  <div ref={slots.window} className="contents" />
                  <div ref={setUiLayer} className="cv-ui pointer-events-none absolute inset-0">
                     <Toolbar board={board} canUndo={snap.canUndo} canRedo={snap.canRedo} />
                     <BoardOptionsMenu onExport={exportBoard} />
                     <StylePanel board={board} />
                     <FormatBar board={board} />
                     <div className="absolute right-[calc(0.75rem+var(--cv-chat-right,0px))] bottom-3 z-[12] flex items-center gap-2">
                        <MinimapButton />
                        <CommentsButton board={board} />
                        <FinderButton board={board} />
                        {!subcanvas && <ZoomBar />}
                        {/* An open subcanvas's zoom bar. */}
                        <div ref={slots.zoom} className="contents" />
                     </div>
                     {/* Above that row: the Finder over the minimap. Clear of the style panel: below it,
                      or left of it (`keepFinderClear` in the style panel sets the two variables). */}
                     <div className="absolute right-[calc(0.75rem+var(--cv-chat-right,0px)+var(--cv-finder-shift,0px))] bottom-[3.75rem] z-30 flex max-h-[var(--cv-finder-max,calc(100%-5rem))] flex-col items-end gap-2">
                        <Finder board={board} sessionId={sessionId} />
                        <CommentsPanel board={board} sessionId={sessionId} />
                        {!subcanvas && <Minimap />}
                        {/* An open subcanvas's minimap. */}
                        <div ref={slots.minimap} className="contents" />
                     </div>
                  </div>
               </div>
            </ContextMenuTrigger>
            <ElementMenu board={board} />
         </ContextMenu>
         {/* Outside the board's element: events from the dialog (a portal) must not reach its handlers. */}
         <BoardExport board={board} wrap={wrap} name={name} />
      </>
   );
});

const PRO_OPTIONS = { hideAttribution: true };
const ORIGIN = { x: 0, y: 0, zoom: 1 };
/** Pan with the middle button (the hand tool pans with any). */
const MIDDLE_BUTTON = [1];

/** React Flow's handlers for `board`: stable, they read what they need when called. */
function useFlowHandlers(board: Board, rf: ReactFlowInstance<FlowNode, FlowEdge>) {
   // Where the marquee began (canvas px): frames it holds whole are picked when it ends.
   const marqueeStart = useRef<{ x: number; y: number } | null>(null);
   return useMemo(() => {
      const endDrag = (ids: readonly string[]) => {
         // Dragged elements join or leave frames by where they landed, in the drag's undo step.
         board.refit(ids.map(ownerOf), board.ui.get().gesture ?? undefined);
         board.ui.set({ gesture: null });
      };
      return {
         onNodesChange: (ch: NodeChangeset<FlowNode>) => applyNodeChanges(board, ch, activeSnap()),
         onEdgesChange: (ch: EdgeChangeset<FlowEdge>) => applyEdgeChanges(board, ch),
         onDragStart: () => board.ui.set({ gesture: newGestureKey("drag") }),
         onNodeDragStop: (_e: unknown, _n: unknown, ns: FlowNode[]) => endDrag(ns.map((n) => n.id)),
         onSelectionDragStop: (_e: unknown, ns: FlowNode[]) => endDrag(ns.map((n) => n.id)),
         onSelectionStart: (e: ReactMouseEvent) => {
            marqueeStart.current = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
            board.ui.set({ marquee: true });
            const done = () => board.ui.get().marquee && board.ui.set({ marquee: false });
            window.addEventListener("pointerup", () => setTimeout(done, 0), {
               once: true,
            });
         },
         onSelectionEnd: (e: ReactMouseEvent) => {
            const a = marqueeStart.current;
            marqueeStart.current = null;
            board.ui.set({ marquee: false });
            if (!a) return;
            const b = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
            const x0 = Math.min(a.x, b.x);
            const y0 = Math.min(a.y, b.y);
            const x1 = Math.max(a.x, b.x);
            const y1 = Math.max(a.y, b.y);
            const whole = board
               .doc()
               .elements.filter((el) => {
                  if (el.type !== "frame") return false;
                  const r = boxOf(el);
                  return r.x >= x0 && r.y >= y0 && r.x + r.w <= x1 && r.y + r.h <= y1;
               })
               .map((el) => el.id);
            if (whole.length) board.select([...board.ui.get().selection, ...whole]);
         },
         onNodeDoubleClick: (e: ReactMouseEvent, n: FlowNode) => {
            if (e.metaKey || e.ctrlKey) return;
            // In a Group: the first double-click drills in, the next acts on the element.
            if (board.drillIn(ownerOf(n.id))) return;
            const el = n.data.el;
            if (el.type === "frame" && el.collapsed) board.openFrame(n.id);
            else if (el.type === "file") board.openFile(n.id);
            // A chip's text is edited in place; a card does nothing (⌘-click opens a link).
            else if (el.type === "link") {
               if (showsAsChip(el)) board.startEditing(n.id);
            } else if (el.type === "task") board.openTaskCard(n.id);
            else board.startEditing(ownerOf(n.id));
         },
         onEdgeClick: (_: unknown, edge: FlowEdge) => onEdgeClick(board, edge),
         onPaneClick: () => {
            board.selectDepLine(null);
            // A click on the empty board closes the task panel (side chats close on any press outside).
            if (board.ui.get().side?.kind === "task") board.closeSide();
         },
         onEdgeDoubleClick: (e: ReactMouseEvent, edge: FlowEdge) => {
            if (e.metaKey || e.ctrlKey || !editsOnDoubleClick(edge) || board.drillIn(edge.id))
               return;
            board.startEditing(edge.id);
         },
      };
   }, [board, rf]);
}
