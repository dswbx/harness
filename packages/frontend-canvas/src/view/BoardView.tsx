import "@xyflow/react/dist/base.css";
import "./canvas.css";
import { registerDropZone } from "@harness/frontend-kit";
import { ContextMenu, ContextMenuTrigger } from "@harness/ui";
import {
   ConnectionMode,
   type EdgeChangeset,
   type EdgeTypes,
   type NodeChangeset,
   type NodeTypes,
   ReactFlow,
   ReactFlowProvider,
   SelectionMode,
   useReactFlow,
   type Viewport,
} from "@xyflow/react";
import {
   type DragEvent as ReactDragEvent,
   type MouseEvent as ReactMouseEvent,
   type ReactNode,
   type PointerEvent as ReactPointerEvent,
   useEffect,
   useMemo,
   useRef,
   useState,
   useSyncExternalStore,
} from "react";
import { Board, BoardContext, newGestureKey, swallowNextClick } from "../board/board";
import { cameraStore } from "../board/camera";
import { FIT_MAX_ZOOM, FIT_PADDING } from "../board/chrome";
import { createFlowMapper, type FlowEdge, type FlowNode, ownerOf, pointEnd } from "../board/flow";
import { type Insertable, isTyping, shortcutFor } from "../board/keys";
import { type Tool, useUi } from "../board/uiState";
import { arrowBounds, arrowGeo, hitTest } from "../doc/geometry";
import { STROKE } from "../doc/look";
import { DEFAULT_SIZE, makeArrow, makeShape, type ShapeType } from "../doc/make";
import type { Op } from "../doc/ops";
import { type ArrowEnd, type CanvasElement, isArrow } from "../doc/schema";
import { ArrowEdge } from "../elements/ArrowEdge";
import { NoteNode } from "../elements/NoteNode";
import {
   FileNode,
   GeoNode,
   ImageNode,
   PlaceholderNode,
   PointNode,
   TextNode,
} from "../elements/nodes";
import { TerminalNode } from "../elements/TerminalNode";
import { Finder, FinderButton } from "../finder/Finder";
import { finderStore } from "../finder/search";
import { ResolvedToggle } from "../side/SideChats";
import type { CanvasStore } from "../store";
import { ElementMenu } from "./ElementMenu";
import { Minimap, MinimapButton } from "./Minimap";
import { minimapStore } from "./minimapState";
import { StylePanel } from "./StylePanel";
import { Toolbar } from "./Toolbar";
import { ZoomBar } from "./ZoomBar";

const nodeTypes: NodeTypes = {
   rect: GeoNode,
   ellipse: GeoNode,
   text: TextNode,
   image: ImageNode,
   file: FileNode,
   note: NoteNode,
   terminal: TerminalNode,
   point: PointNode,
   placeholder: PlaceholderNode,
};
const edgeTypes: EdgeTypes = { arrow: ArrowEdge };

/** Tools that draw on a drag (or click) instead of selecting. */
const GESTURE_TOOLS = new Set<Tool>(["rect", "ellipse", "text", "arrow", "area"]);
/** An area for a side chat smaller than this (canvas px, each side) is a click: nothing happens. */
const AREA_MIN = 8;
/** Under this many screen px a press is a click, not a drag. */
const DRAG_MIN = 4;

type Gesture = { tool: Tool; sx: number; sy: number; cx: number; cy: number };

const round = (v: number) => Math.round(v * 100) / 100;

/** The canvas point at the middle of the board on screen (where a paste goes). */
function viewCenter(
   rf: { screenToFlowPosition: (p: { x: number; y: number }) => { x: number; y: number } },
   el: HTMLElement | null,
) {
   const r = el?.getBoundingClientRect();
   return r
      ? rf.screenToFlowPosition({ x: r.left + r.width / 2, y: r.top + r.height / 2 })
      : { x: 0, y: 0 };
}

/**
 * The board of one Session: React Flow drawing the Canvas Document of `store`. `children` float over
 * it in screen space (the Master Chat), outside the board's own input handling, with the board
 * (`useBoard`) and React Flow (`useReactFlow`) in reach.
 */
export function BoardView({
   sessionId,
   store,
   children,
}: {
   sessionId: string;
   store: CanvasStore;
   children?: ReactNode;
}) {
   const board = useMemo(() => {
      const b = new Board(store);
      // The Finder and the minimap as the user left them in this Session.
      b.ui.set({
         finder: finderStore(sessionId).get().open,
         minimap: minimapStore(sessionId).get(),
      });
      return b;
   }, [store, sessionId]);
   useEffect(() => () => board.dispose(), [board]);
   useEffect(() => board.watchAgent(), [board]);
   return (
      <BoardContext.Provider value={board}>
         <ReactFlowProvider>
            <BoardInner board={board} sessionId={sessionId} />
            {children}
         </ReactFlowProvider>
      </BoardContext.Provider>
   );
}

/** Outlines the elements in `flash` (an Agent changed them) in violet. */
function FlashStyle({ board }: { board: Board }) {
   const flash = useUi(board.ui, (s) => s.flash);
   if (!flash.length) return null;
   const ids = flash.map((id) => `[data-id="${CSS.escape(id)}"]`);
   const nodes = ids.map((s) => `.harness-canvas .react-flow__node${s}`).join(",");
   const edges = ids.map((s) => `.harness-canvas .react-flow__edge${s}`).join(",");
   return (
      <style>{`${nodes}{outline:2px solid var(--cv-flash);outline-offset:3px;border-radius:4px}${edges}{filter:drop-shadow(0 0 3px var(--cv-flash))}`}</style>
   );
}

function BoardInner({ board, sessionId }: { board: Board; sessionId: string }) {
   const snap = useSyncExternalStore(board.store.subscribe, board.store.getSnapshot);
   const doc = snap.doc;
   const selection = useUi(board.ui, (s) => s.selection);
   const editingId = useUi(board.ui, (s) => s.editing?.id ?? null);
   const tool = useUi(board.ui, (s) => s.tool);
   const space = useUi(board.ui, (s) => s.space);
   const rf = useReactFlow<FlowNode, FlowEdge>();
   const wrap = useRef<HTMLDivElement>(null);
   const [gesture, setGesture] = useState<Gesture | null>(null);
   const camera = useMemo(() => cameraStore(sessionId), [sessionId]);
   const toFlow = useMemo(createFlowMapper, []);
   const { nodes, edges } = useMemo(
      () => toFlow(doc, selection, editingId),
      [toFlow, doc, selection, editingId],
   );

   // The document changed (undo, a reload): drop selected ids that are gone.
   // biome-ignore lint/correctness/useExhaustiveDependencies: runs on document change
   useEffect(() => board.dropGone(), [board, doc]);

   // React Flow -> document

   const onNodesChange = (changes: NodeChangeset<FlowNode>) => {
      const cur = board.doc();
      const byId = new Map(cur.elements.map((e) => [e.id, e]));
      const positions = new Map<string, { x: number; y: number }>();
      const resized = new Map<string, { w: number; h: number }>();
      const on = new Set<string>();
      const off = new Set<string>();
      let measuredChanged = false;
      for (const ch of changes) {
         if (ch.type === "position" && ch.position) positions.set(ch.id, ch.position);
         else if (ch.type === "dimensions" && ch.dimensions) {
            const { width: w, height: h } = ch.dimensions;
            if (!pointEnd(ch.id) && board.measured(ch.id, w, h)) measuredChanged = true;
            if (ch.resizing || ch.setAttributes) resized.set(ch.id, { w, h });
         } else if (ch.type === "select") (ch.selected ? on : off).add(ownerOf(ch.id));
      }
      const ops: Op[] = [];
      // Resizes: position (left or top handle) and size in one update.
      for (const [id, size] of resized) {
         const el = byId.get(id);
         if (!el || isArrow(el)) continue;
         const p = positions.get(id);
         const patch: Record<string, unknown> =
            el.type === "text"
               ? { w: Math.round(size.w) }
               : { w: Math.round(size.w), h: Math.round(size.h) };
         if (p) Object.assign(patch, { x: round(p.x), y: round(p.y) });
         if (el.measured && el.type !== "text")
            patch.measured = { w: Math.round(size.w), h: Math.round(size.h) };
         ops.push({ op: "update", id, patch });
      }
      // Moves: one op per shared delta; a moved loose arrow end moves its arrow.
      const moves = new Map<string, { dx: number; dy: number; ids: Set<string> }>();
      for (const [nodeId, p] of positions) {
         if (resized.has(nodeId)) continue;
         const end = pointEnd(nodeId);
         const owner = byId.get(ownerOf(nodeId));
         if (!owner) continue;
         let from: { x: number; y: number };
         if (end && isArrow(owner)) {
            const e = owner[end];
            if ("element" in e) continue;
            from = e;
         } else from = owner;
         const dx = round(p.x) - from.x;
         const dy = round(p.y) - from.y;
         if (!dx && !dy) continue;
         const k = `${dx},${dy}`;
         const m = moves.get(k) ?? { dx, dy, ids: new Set<string>() };
         m.ids.add(owner.id);
         moves.set(k, m);
      }
      for (const m of moves.values()) ops.push({ op: "move", ids: [...m.ids], dx: m.dx, dy: m.dy });
      if (ops.length)
         board.apply(ops, { undoKey: board.ui.get().gesture ?? newGestureKey("move") });
      if (on.size || off.size) {
         const cur = board.ui.get().selection;
         board.select([...new Set([...cur.filter((id) => !off.has(id) || on.has(id)), ...on])]);
      }
      if (measuredChanged) board.ui.set({ measureTick: board.ui.get().measureTick + 1 });
   };

   const onEdgesChange = (changes: EdgeChangeset<FlowEdge>) => {
      const on = new Set<string>();
      const off = new Set<string>();
      for (const ch of changes) if (ch.type === "select") (ch.selected ? on : off).add(ch.id);
      if (!on.size && !off.size) return;
      const cur = board.ui.get().selection;
      board.select([...new Set([...cur.filter((id) => !off.has(id) || on.has(id)), ...on])]);
   };

   // Drawing: shape tools and arrows

   const toFlowPt = (x: number, y: number) => rf.screenToFlowPosition({ x, y });

   const create = (el: CanvasElement, key: string) => {
      board.apply([{ op: "create", element: el }], { undoKey: key });
      board.ui.set({ tool: "select" });
      board.select([el.id]);
   };

   const finishGesture = (g: Gesture) => {
      const doc = board.doc();
      const style = board.ui.get().style;
      const key = newGestureKey("create");
      const dragged = Math.hypot(g.cx - g.sx, g.cy - g.sy) > DRAG_MIN;
      const a = toFlowPt(g.sx, g.sy);
      const b = toFlowPt(g.cx, g.cy);
      const box = {
         x: round(Math.min(a.x, b.x)),
         y: round(Math.min(a.y, b.y)),
         w: Math.round(Math.abs(b.x - a.x)),
         h: Math.round(Math.abs(b.y - a.y)),
      };
      if (g.tool === "area") {
         board.ui.set({ tool: "select" });
         if (dragged && box.w >= AREA_MIN && box.h >= AREA_MIN) board.startSideChat({ area: box });
         return;
      }
      if (g.tool === "arrow") {
         board.ui.set({ hoverTarget: null });
         if (!dragged) return;
         const fromHit = hitTest(doc, a, undefined, board.sizes);
         const toHit = hitTest(doc, b, fromHit ? new Set([fromHit]) : undefined, board.sizes);
         const end = (hit: string | null, p: { x: number; y: number }): ArrowEnd =>
            hit ? { element: hit } : { x: round(p.x), y: round(p.y) };
         const arrow = makeArrow(end(fromHit, a), end(toHit, b), style);
         Object.assign(
            arrow,
            arrowBounds(arrowGeo(doc, arrow, STROKE[style.strokeWidth], board.sizes)),
         );
         return create(arrow, key);
      }
      const type = g.tool as ShapeType;
      if (type === "text") {
         const w = dragged && box.w > 24 ? box.w : 0;
         const el = makeShape("text", { x: round(a.x), y: round(a.y - 16), w, h: 0 }, style);
         create(el, key);
         return board.startEditing(el.id, { key, created: true });
      }
      const [dw, dh] = DEFAULT_SIZE[type];
      const el = dragged
         ? makeShape(type, { ...box, w: Math.max(box.w, 16), h: Math.max(box.h, 16) }, style)
         : makeShape(type, { x: round(a.x - dw / 2), y: round(a.y - dh / 2), w: dw, h: dh }, style);
      create(el, key);
   };

   const inBoard = (t: EventTarget | null) =>
      t instanceof Node && !!wrap.current?.contains(t) && !(t as Element).closest?.(".cv-ui");

   const onPointerDownCapture = (e: ReactPointerEvent) => {
      // Keys go to the board once the user works in it.
      const root = wrap.current;
      if (root && !root.contains(document.activeElement)) root.focus({ preventScroll: true });
      if (!GESTURE_TOOLS.has(tool) || e.button !== 0 || space || !inBoard(e.target)) return;
      e.nativeEvent.stopPropagation();
      e.preventDefault();
      const g: Gesture = { tool, sx: e.clientX, sy: e.clientY, cx: e.clientX, cy: e.clientY };
      setGesture(g);
      const move = (ev: PointerEvent) => {
         g.cx = ev.clientX;
         g.cy = ev.clientY;
         if (g.tool === "arrow")
            board.ui.set({
               hoverTarget: hitTest(
                  board.doc(),
                  toFlowPt(ev.clientX, ev.clientY),
                  undefined,
                  board.sizes,
               ),
            });
         setGesture({ ...g });
      };
      const up = () => {
         window.removeEventListener("pointermove", move);
         window.removeEventListener("pointerup", up);
         setGesture(null);
         swallowNextClick();
         finishGesture(g);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
   };
   const onMouseDownCapture = (e: ReactMouseEvent) => {
      if (e.button !== 0) return;
      // d3-zoom listens to mousedown: stop it too, so the pane does not pan or start a marquee.
      if (GESTURE_TOOLS.has(tool) && !space && inBoard(e.target)) e.nativeEvent.stopPropagation();
      // A press on the empty board starts no text selection: a marquee dragged over the Master Chat
      // or a side chat selects elements, not their text. Like a click: a selection made before goes,
      // and the focus moves to the board (the default action, prevented here, did both).
      if ((e.target as Element).classList?.contains("react-flow__pane")) {
         e.preventDefault();
         window.getSelection()?.removeAllRanges();
         wrap.current?.focus({ preventScroll: true });
      }
   };

   // Like tldraw: a double-click on empty canvas makes a text. Cmd + double-click starts a side chat,
   // pinned to the element under the pointer, else to the point.
   const onDoubleClick = (e: ReactMouseEvent) => {
      if (tool !== "select") return;
      if (e.metaKey || e.ctrlKey) {
         if (!inBoard(e.target)) return;
         const p = toFlowPt(e.clientX, e.clientY);
         const hit = hitTest(board.doc(), p, undefined, board.sizes);
         board.select([]);
         return board.startSideChat(hit ? { element: hit } : { x: round(p.x), y: round(p.y) });
      }
      if (!(e.target as HTMLElement).classList.contains("react-flow__pane")) return;
      const p = toFlowPt(e.clientX, e.clientY);
      const key = newGestureKey("create");
      const el = makeShape(
         "text",
         { x: round(p.x), y: round(p.y - 16), w: 0, h: 0 },
         board.ui.get().style,
      );
      create(el, key);
      board.startEditing(el.id, { key, created: true });
   };

   // A press outside the element in edit mode leaves edit mode.
   useEffect(() => {
      const down = (e: PointerEvent) => {
         const id = board.ui.get().editing?.id;
         if (!id) return;
         const t = e.target as Element;
         const sel = CSS.escape(id);
         if (t.closest?.(`[data-id="${sel}"], [data-element="${sel}"], .cv-ui`)) return;
         board.stopEditing();
      };
      window.addEventListener("pointerdown", down, true);
      return () => window.removeEventListener("pointerdown", down, true);
   }, [board]);

   // Notes and terminals go in the middle of the view.
   const insertRef = useRef<(what: Insertable) => void>(() => {});
   insertRef.current = (what) => {
      const at = viewCenter(rf, wrap.current);
      void (what === "note" ? board.insertNote(at) : board.insertTerminal(at));
   };
   const insert = useMemo(() => (what: Insertable) => insertRef.current(what), []);

   // Keyboard and clipboard

   useEffect(() => {
      /** The board takes keys while the focus is in it (or nowhere), not in the sidebar or a dialog. */
      const focused = () => {
         const a = document.activeElement;
         return !a || a === document.body || !!wrap.current?.contains(a);
      };
      let pasteFallback: ReturnType<typeof setTimeout> | undefined;
      const keydown = (e: KeyboardEvent) => {
         if (!focused()) return;
         const ui = board.ui.get();
         if (e.code === "Space" && !ui.editing && !isTyping(e.target) && !e.metaKey && !e.ctrlKey) {
            if (!ui.space) board.ui.set({ space: true });
            return;
         }
         const editing = ui.editing
            ? board.find(ui.editing.id)?.type === "terminal"
               ? "terminal"
               : true
            : false;
         const sc = shortcutFor(e, editing);
         if (!sc) return;
         const prevent = () => e.preventDefault();
         switch (sc.kind) {
            case "escape":
               if (ui.editing) {
                  prevent();
                  e.stopPropagation();
                  board.stopEditing();
                  wrap.current?.focus({ preventScroll: true });
               } else if (ui.side) board.closeSide();
               else if (ui.finder) board.ui.set({ finder: false });
               else if (ui.tool !== "select") board.setTool("select");
               else board.select([]);
               return;
            case "tool":
               return board.setTool(sc.tool);
            case "insert":
               prevent();
               return insert(sc.what);
            case "delete":
               prevent();
               return board.deleteSelection();
            case "undo":
               prevent();
               return board.undo();
            case "redo":
               prevent();
               return board.redo();
            case "copy": {
               // The copy event writes the clipboard; this also covers a webview that sends none.
               const text = board.copy();
               if (text) void navigator.clipboard?.writeText(text).catch(() => {});
               return;
            }
            case "paste":
               // The paste event brings the clipboard; without one, paste what this board copied.
               clearTimeout(pasteFallback);
               pasteFallback = setTimeout(() => {
                  const text = board.lastCopied();
                  if (text) board.paste(text);
               }, 100);
               return;
            case "duplicate":
               prevent();
               return board.duplicate();
            case "selectAll":
               prevent();
               return board.selectAll();
            case "front":
               return board.reorder("front");
            case "back":
               return board.reorder("back");
            case "edit": {
               const sel = ui.selection;
               if (sel.length !== 1) return;
               prevent();
               return board.startEditing(sel[0]!);
            }
            case "zoomFit":
               prevent();
               return void rf.fitView({
                  padding: FIT_PADDING,
                  maxZoom: FIT_MAX_ZOOM,
                  duration: 200,
               });
            case "zoom100":
               prevent();
               return void rf.zoomTo(1, { duration: 200 });
         }
      };
      const keyup = (e: KeyboardEvent) => {
         if (e.code === "Space" && board.ui.get().space) board.ui.set({ space: false });
      };
      const blur = () => {
         if (board.ui.get().space) board.ui.set({ space: false });
      };
      const ours = (e: Event) => focused() && !isTyping(e.target) && !board.ui.get().editing;
      // WebKit enables the menu's Copy and Paste only when the page asks for them.
      const before = (e: Event) => {
         if (ours(e)) e.preventDefault();
      };
      const copy = (e: ClipboardEvent) => {
         if (!ours(e)) return;
         const text = board.copy();
         if (!text || !e.clipboardData) return;
         e.clipboardData.setData("text/plain", text);
         e.preventDefault();
      };
      // Board elements first (our own copy), else images and files from the clipboard, at the view's center.
      const paste = (e: ClipboardEvent) => {
         if (!ours(e)) return;
         clearTimeout(pasteFallback);
         const text = e.clipboardData?.getData("text/plain");
         const files = [...(e.clipboardData?.files ?? [])];
         if (board.pasteFrom(text, files, viewCenter(rf, wrap.current))) e.preventDefault();
      };
      window.addEventListener("keydown", keydown, true);
      window.addEventListener("keyup", keyup);
      window.addEventListener("blur", blur);
      document.addEventListener("beforecopy", before);
      document.addEventListener("beforepaste", before);
      document.addEventListener("copy", copy);
      document.addEventListener("paste", paste);
      return () => {
         clearTimeout(pasteFallback);
         window.removeEventListener("keydown", keydown, true);
         window.removeEventListener("keyup", keyup);
         window.removeEventListener("blur", blur);
         document.removeEventListener("beforecopy", before);
         document.removeEventListener("beforepaste", before);
         document.removeEventListener("copy", copy);
         document.removeEventListener("paste", paste);
      };
   }, [board, rf, insert]);

   // Dropped files. Tauri delivers them to the window as paths (a drop zone, so a drop over the board
   // is not taken by the Master Chat's prompt box); a browser sends an HTML5 drop with bytes.
   useEffect(
      () =>
         registerDropZone({
            el: () => wrap.current,
            over: (on) => {
               if (board.ui.get().fileOver !== on) board.ui.set({ fileOver: on });
            },
            drop: (paths, point) =>
               void board.addFiles(
                  paths.map((path) => ({ type: "path", path })),
                  point ? rf.screenToFlowPosition(point) : viewCenter(rf, wrap.current),
               ),
         }),
      [board, rf],
   );
   const hasFiles = (e: ReactDragEvent) => e.dataTransfer.types.includes("Files");
   const onDragOver = (e: ReactDragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      if (!board.ui.get().fileOver) board.ui.set({ fileOver: true });
   };
   const onDragLeave = (e: ReactDragEvent) => {
      if (!wrap.current?.contains(e.relatedTarget as Node | null))
         board.ui.set({ fileOver: false });
   };
   const onDrop = (e: ReactDragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      board.ui.set({ fileOver: false });
      const files = [...e.dataTransfer.files];
      if (files.length) void board.addFileList(files, toFlowPt(e.clientX, e.clientY));
   };

   // Context menu: right-click on an element selects it (unless it is in the selection).
   const onContextMenu = (e: ReactMouseEvent) => {
      const t = e.target as Element;
      const hit = t.closest?.(".react-flow__node, .react-flow__edge, [data-element]");
      const raw = hit?.getAttribute("data-id") ?? hit?.getAttribute("data-element");
      const id = raw ? ownerOf(raw) : null;
      if (!id || !board.find(id) || board.ui.get().editing) {
         // No menu on empty canvas or while editing.
         e.preventDefault();
         return;
      }
      if (!board.ui.get().selection.includes(id)) board.select([id]);
   };

   // Camera: where the user last looked, else fit the elements.
   const initial = useMemo(() => camera.get(), [camera]);
   const onInit = () => {
      if (!initial && board.doc().elements.length)
         void rf.fitView({ padding: FIT_PADDING, maxZoom: 1 });
   };
   const onMoveEnd = (_: unknown, v: Viewport) =>
      camera.set({ x: round(v.x), y: round(v.y), zoom: v.zoom });

   const isSelect = tool === "select" && !space;
   const cursor =
      space || tool === "hand" ? "grab" : GESTURE_TOOLS.has(tool) ? "crosshair" : undefined;
   const preview =
      gesture && Math.hypot(gesture.cx - gesture.sx, gesture.cy - gesture.sy) > DRAG_MIN
         ? gesture
         : null;
   const rect = wrap.current?.getBoundingClientRect();

   return (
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
               onContextMenu={onContextMenu}
               onDragOver={onDragOver}
               onDragLeave={onDragLeave}
               onDrop={onDrop}
            >
               <ReactFlow<FlowNode, FlowEdge>
                  nodes={nodes}
                  edges={edges}
                  nodeTypes={nodeTypes}
                  edgeTypes={edgeTypes}
                  onNodesChange={onNodesChange}
                  onEdgesChange={onEdgesChange}
                  onNodeDragStart={() => board.ui.set({ gesture: newGestureKey("drag") })}
                  onSelectionDragStart={() => board.ui.set({ gesture: newGestureKey("drag") })}
                  onNodeDragStop={() => board.ui.set({ gesture: null })}
                  onSelectionDragStop={() => board.ui.set({ gesture: null })}
                  onNodeDoubleClick={(e, n) => {
                     if (e.metaKey || e.ctrlKey) return;
                     if (n.data.el.type === "file") board.openFile(n.id);
                     else board.startEditing(ownerOf(n.id));
                  }}
                  onEdgeDoubleClick={(e, edge) => {
                     if (!e.metaKey && !e.ctrlKey) board.startEditing(edge.id);
                  }}
                  onInit={onInit}
                  onMoveEnd={onMoveEnd}
                  proOptions={{ hideAttribution: true }}
                  zIndexMode="manual"
                  minZoom={0.1}
                  maxZoom={8}
                  defaultViewport={initial ?? { x: 0, y: 0, zoom: 1 }}
                  // Navigation like tldraw: wheel pans, pinch or Cmd+wheel zooms, Space+drag pans.
                  panOnScroll
                  zoomOnScroll={false}
                  zoomOnPinch
                  zoomActivationKeyCode="Meta"
                  zoomOnDoubleClick={false}
                  panActivationKeyCode="Space"
                  panOnDrag={tool === "hand" ? true : [1]}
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
               />
               {preview && rect && <GesturePreview g={preview} ox={rect.left} oy={rect.top} />}
               <FlashStyle board={board} />
               <FileDropLayer board={board} />
               <div className="cv-ui pointer-events-none absolute inset-0">
                  <Toolbar
                     board={board}
                     canUndo={snap.canUndo}
                     canRedo={snap.canRedo}
                     onInsert={insert}
                  />
                  <StylePanel board={board} />
                  <div className="absolute right-[calc(0.75rem+var(--cv-chat-right,0px))] bottom-3 flex items-center gap-2">
                     <MinimapButton board={board} />
                     <FinderButton board={board} />
                     <ZoomBar />
                  </div>
                  {/* Above that row: the Finder (or "Show resolved") over the minimap. Clear of the style panel: below it,
                      or left of it (`keepFinderClear` in the style panel sets the two variables). */}
                  <div className="absolute right-[calc(0.75rem+var(--cv-chat-right,0px)+var(--cv-finder-shift,0px))] bottom-[3.75rem] z-30 flex max-h-[var(--cv-finder-max,calc(100%-5rem))] flex-col items-end gap-2">
                     <Finder board={board} sessionId={sessionId} />
                     <ResolvedToggle board={board} />
                     <Minimap board={board} sessionId={sessionId} />
                  </div>
               </div>
            </div>
         </ContextMenuTrigger>
         <ElementMenu board={board} />
      </ContextMenu>
   );
}

/** While files are dragged over the board: a dashed frame. And the board's notice (a refused drop). */
function FileDropLayer({ board }: { board: Board }) {
   const over = useUi(board.ui, (s) => s.fileOver);
   const notice = useUi(board.ui, (s) => s.notice);
   return (
      <>
         {over && (
            <div className="pointer-events-none absolute inset-2 grid place-items-center rounded-xl border-2 border-dashed border-[var(--cv-sel)] bg-[var(--cv-sel)]/5">
               <span className="rounded-md bg-card px-3 py-1.5 text-sm shadow-overlay">
                  Drop to add to the board
               </span>
            </div>
         )}
         {notice && (
            <div
               role="status"
               className="pointer-events-none absolute top-16 left-1/2 max-w-md -translate-x-1/2 rounded-lg border bg-card px-3 py-2 text-xs text-destructive shadow-overlay"
            >
               {notice}
            </div>
         )}
      </>
   );
}

function GesturePreview({ g, ox, oy }: { g: Gesture; ox: number; oy: number }) {
   const x = Math.min(g.sx, g.cx) - ox;
   const y = Math.min(g.sy, g.cy) - oy;
   const w = Math.abs(g.cx - g.sx);
   const h = Math.abs(g.cy - g.sy);
   if (g.tool === "arrow")
      return (
         <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden>
            <line
               x1={g.sx - ox}
               y1={g.sy - oy}
               x2={g.cx - ox}
               y2={g.cy - oy}
               stroke="var(--cv-sel)"
               strokeWidth={2}
               strokeDasharray="6 4"
            />
         </svg>
      );
   if (g.tool === "area")
      return (
         <div
            className="pointer-events-none absolute rounded-md border-[1.5px] border-dashed border-amber-400/80 bg-amber-400/5"
            style={{ left: x, top: y, width: w, height: h }}
         />
      );
   return (
      <div
         className={`pointer-events-none absolute border border-[var(--cv-sel)] ${g.tool === "ellipse" ? "rounded-[50%]" : "rounded-md"}`}
         style={{ left: x, top: y, width: w, height: h }}
      />
   );
}
