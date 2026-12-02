import {
  Background,
  BackgroundVariant,
  ConnectionMode,
  type Edge,
  type EdgeChangeset,
  type EdgeTypes,
  type NodeChangeset,
  type NodeTypes,
  ReactFlow,
  SelectionMode,
  useReactFlow,
} from "@xyflow/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowEdge } from "./ArrowEdge";
import { type ArrowEnd, DEFAULT_SIZE, isArrow, makeShape, newId, type Shape } from "./doc";
import { type FlowNode, ownerOf, POINT_SEP, toFlow } from "./flow";
import { hitTest, shapesInRect } from "./geometry";
import { MarkdownNode } from "./nodes/MarkdownNode";
import { GeoNode, PointNode, TextNode } from "./nodes/shapes";
import { TerminalNode } from "./nodes/TerminalNode";
import {
  addShape,
  copy,
  deleteSelection,
  duplicate,
  getState,
  measured,
  paste,
  record,
  redo,
  reorder,
  select,
  setState,
  setTool,
  startEditing,
  stopEditing,
  swallowNextClick,
  type Tool,
  undo,
  updateDoc,
  useStore,
} from "./store";

const nodeTypes: NodeTypes = { rect: GeoNode, ellipse: GeoNode, text: TextNode, markdown: MarkdownNode, terminal: TerminalNode, point: PointNode };
const edgeTypes: EdgeTypes = { arrow: ArrowEdge };

const CREATE_TOOLS = new Set<Tool>(["rect", "ellipse", "text", "markdown", "terminal"]);
const GESTURE_TOOLS = new Set<Tool>([...CREATE_TOOLS, "arrow", "area"]);
const EDITABLE = new Set(["rect", "ellipse", "text", "markdown", "terminal"]);

export const TOOL_KEYS: Record<string, Tool> = { v: "select", h: "hand", r: "rect", o: "ellipse", t: "text", a: "arrow", m: "markdown", k: "terminal", l: "area" };

type Gesture = { tool: Tool; sx: number; sy: number; cx: number; cy: number };

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || !!t.closest(".xterm"));

export function Canvas() {
  const doc = useStore((s) => s.doc);
  const selection = useStore((s) => s.selection);
  const editingId = useStore((s) => s.editingId);
  const tool = useStore((s) => s.tool);
  const grid = useStore((s) => s.grid);
  const rf = useReactFlow();
  const wrap = useRef<HTMLDivElement>(null);
  const [gesture, setGesture] = useState<Gesture | null>(null);
  const [space, setSpace] = useState(false);

  // Debug handle for the console and for agents: window.__rf.zoomTo(2), window.__rf.getViewport() ...
  useEffect(() => {
    (window as unknown as { __rf: typeof rf }).__rf = rf;
  }, [rf]);

  const { nodes, edges } = useMemo(() => toFlow(doc, selection, editingId), [doc, selection, editingId]);

  // ---- React Flow -> doc -------------------------------------------------------

  const onNodesChange = useCallback((changes: NodeChangeset<FlowNode>) => {
    const moves = new Map<string, { x: number; y: number }>();
    const sizes = new Map<string, { w: number; h: number }>();
    const on = new Set<string>();
    const off = new Set<string>();
    let measureChanged = false;
    for (const ch of changes) {
      if (ch.type === "position" && ch.position) moves.set(ch.id, ch.position);
      else if (ch.type === "dimensions" && ch.dimensions) {
        const { width: w, height: h } = ch.dimensions;
        const prev = measured.get(ch.id);
        if (!prev || prev.w !== w || prev.h !== h) measureChanged = true;
        measured.set(ch.id, { w, h });
        if (ch.resizing || ch.setAttributes) sizes.set(ch.id, { w, h });
      } else if (ch.type === "select") (ch.selected ? on : off).add(ownerOf(ch.id));
    }
    if (moves.size || sizes.size) {
      updateDoc(
        (d) => ({
          ...d,
          shapes: d.shapes.map((s) => {
            if (isArrow(s)) {
              const f = moves.get(`${s.id}${POINT_SEP}from`);
              const t = moves.get(`${s.id}${POINT_SEP}to`);
              return f || t ? { ...s, ...(f ? { from: f } : {}), ...(t ? { to: t } : {}) } : s;
            }
            const p = moves.get(s.id);
            const z = sizes.get(s.id);
            if (!p && !z) return s;
            const next = { ...s, ...(p ?? {}) } as Shape;
            if (z && next.type === "text") next.w = Math.round(z.w);
            else if (z && !isArrow(next)) Object.assign(next, { w: Math.round(z.w), h: Math.round(z.h) });
            return next;
          }),
        }),
        { record: false },
      );
    }
    if (on.size || off.size) {
      const cur = getState().selection;
      const next = [...new Set([...cur.filter((id) => !off.has(id) || on.has(id)), ...on])];
      if (next.length !== cur.length || next.some((id, i) => id !== cur[i])) select(next);
    }
    if (measureChanged) setState({ measureTick: getState().measureTick + 1 });
  }, []);

  const onEdgesChange = useCallback((changes: EdgeChangeset<Edge>) => {
    const on = new Set<string>();
    const off = new Set<string>();
    for (const ch of changes) if (ch.type === "select") (ch.selected ? on : off).add(ch.id);
    if (!on.size && !off.size) return;
    const cur = getState().selection;
    const next = [...new Set([...cur.filter((id) => !off.has(id) || on.has(id)), ...on])];
    if (next.length !== cur.length || next.some((id, i) => id !== cur[i])) select(next);
  }, []);

  // ---- creation gestures (shape tools, arrow, area) ---------------------------

  const toFlowPt = (x: number, y: number) => rf.screenToFlowPosition({ x, y });

  const finishGesture = (g: Gesture) => {
    const st = getState();
    const dragged = Math.hypot(g.cx - g.sx, g.cy - g.sy) > 4;
    const a = toFlowPt(g.sx, g.sy);
    const b = toFlowPt(g.cx, g.cy);
    const box = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };

    if (g.tool === "area") {
      if (!dragged) return;
      const result = shapesInRect(st.doc, box);
      console.log("[area select]", { rect: box, ...result });
      setState({ areaResult: result });
      return;
    }
    if (g.tool === "arrow") {
      setState({ hoverTarget: null });
      if (!dragged) return;
      const fromHit = hitTest(st.doc, a);
      const toHit = hitTest(st.doc, b, fromHit ? new Set([fromHit]) : undefined);
      const end = (hit: string | null, p: { x: number; y: number }): ArrowEnd => (hit ? { shape: hit } : { x: p.x, y: p.y });
      const id = newId("arrow");
      addShape({ id, type: "arrow", from: end(fromHit, a), to: end(toHit, b), bend: 0, label: "", color: st.style.color, strokeWidth: st.style.strokeWidth, head: "end" });
      setTool("select");
      select([id]);
      return;
    }
    const type = g.tool as Exclude<Shape["type"], "arrow">;
    const [dw, dh] = DEFAULT_SIZE[type];
    const shape = dragged && type !== "text" ? makeShape(type, box.x, box.y, Math.max(box.w, 16), Math.max(box.h, 16), st.style) : makeShape(type, a.x - dw / 2, a.y - dh / 2, dw, dh, st.style);
    if (shape.type === "text") {
      shape.x = a.x;
      shape.y = a.y - 16;
      if (dragged && box.w > 24) shape.w = Math.round(box.w);
    }
    addShape(shape);
    setTool("select");
    select([shape.id]);
    if (shape.type === "text") setState({ editingId: shape.id });
  };

  const onPointerDownCapture = (e: React.PointerEvent) => {
    if (!GESTURE_TOOLS.has(tool) || e.button !== 0 || space) return;
    if ((e.target as HTMLElement).closest(".ui-layer")) return;
    e.nativeEvent.stopPropagation();
    e.preventDefault();
    const g: Gesture = { tool, sx: e.clientX, sy: e.clientY, cx: e.clientX, cy: e.clientY };
    setGesture(g);
    const move = (ev: PointerEvent) => {
      g.cx = ev.clientX;
      g.cy = ev.clientY;
      if (g.tool === "arrow") setState({ hoverTarget: hitTest(getState().doc, toFlowPt(ev.clientX, ev.clientY)) });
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
  // d3-zoom listens to mousedown; stop it too so the pane does not pan or marquee.
  const onMouseDownCapture = (e: React.MouseEvent) => {
    if (GESTURE_TOOLS.has(tool) && e.button === 0 && !space && !(e.target as HTMLElement).closest(".ui-layer")) e.nativeEvent.stopPropagation();
  };

  // tldraw: double-click on empty canvas creates text.
  const onDoubleClick = (e: React.MouseEvent) => {
    if (tool !== "select" || !(e.target as HTMLElement).classList.contains("react-flow__pane")) return;
    const p = toFlowPt(e.clientX, e.clientY);
    const shape = makeShape("text", p.x, p.y - 16, 0, 0, getState().style);
    addShape(shape);
    select([shape.id]);
    setState({ editingId: shape.id });
  };

  // ---- leaving edit mode ------------------------------------------------------

  useEffect(() => {
    const down = (e: PointerEvent) => {
      const id = getState().editingId;
      if (!id) return;
      const t = e.target as HTMLElement;
      if (t.closest(`[data-id="${CSS.escape(id)}"]`) || t.closest(`[data-edit-owner="${CSS.escape(id)}"]`) || t.closest(".ui-layer")) return;
      stopEditing();
    };
    window.addEventListener("pointerdown", down, true);
    return () => window.removeEventListener("pointerdown", down, true);
  }, []);

  // ---- keyboard ---------------------------------------------------------------

  useEffect(() => {
    const keydown = (e: KeyboardEvent) => {
      const st = getState();
      if (e.key === "Escape") {
        if (st.editingId) {
          e.preventDefault();
          e.stopPropagation();
          stopEditing();
          (document.activeElement as HTMLElement | null)?.blur();
          return;
        }
        if (st.tool !== "select") setTool("select");
        else select([]);
        return;
      }
      if (isTyping(e.target) || st.editingId) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (e.code === "Space") {
        setSpace(true);
        return;
      }
      if (mod) {
        const map: Record<string, () => void> = {
          z: () => (e.shiftKey ? redo() : undo()),
          y: redo,
          c: copy,
          v: paste,
          d: duplicate,
          a: () => select(st.doc.shapes.map((s) => s.id)),
        };
        if (map[k]) {
          e.preventDefault();
          map[k]();
        }
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        deleteSelection();
        return;
      }
      if (e.key === "Enter" && st.selection.length === 1) {
        const s = st.doc.shapes.find((x) => x.id === st.selection[0]);
        if (s && (EDITABLE.has(s.type) || isArrow(s))) {
          e.preventDefault();
          startEditing(s.id);
        }
        return;
      }
      if (e.key === "]") return reorder("front");
      if (e.key === "[") return reorder("back");
      if (e.shiftKey && e.key === "!") return void rf.fitView({ padding: 0.2, duration: 200 });
      if (e.shiftKey && e.code === "Digit0") return void rf.zoomTo(1, { duration: 200 });
      if (e.altKey || e.shiftKey) return;
      if (TOOL_KEYS[k]) setTool(TOOL_KEYS[k]);
    };
    const keyup = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpace(false);
    };
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("keyup", keyup);
    return () => {
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener("keyup", keyup);
    };
  }, [rf]);

  // ---- render -------------------------------------------------------------------

  const isSelect = tool === "select" && !space;
  const cursor = space || tool === "hand" ? "grab" : GESTURE_TOOLS.has(tool) ? "crosshair" : "default";
  const preview = gesture && Math.hypot(gesture.cx - gesture.sx, gesture.cy - gesture.sy) > 4 ? gesture : null;
  const rect = wrap.current?.getBoundingClientRect();

  return (
    <div
      ref={wrap}
      className="absolute inset-0"
      style={{ cursor }}
      onPointerDownCapture={onPointerDownCapture}
      onMouseDownCapture={onMouseDownCapture}
      onDoubleClick={onDoubleClick}
    >
      <ReactFlow<FlowNode, Edge>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeDragStart={() => record()}
        onSelectionDragStart={() => record()}
        onNodeDoubleClick={(_, n) => {
          const s = getState().doc.shapes.find((x) => x.id === ownerOf(n.id));
          if (s && EDITABLE.has(s.type)) startEditing(s.id);
        }}
        onEdgeDoubleClick={(_, edge) => startEditing(edge.id)}
        forceColorMode="dark"
        proOptions={{ hideAttribution: true }}
        zIndexMode="manual"
        minZoom={0.1}
        maxZoom={8}
        defaultViewport={{ x: 0, y: 0, zoom: 1 }}
        // navigation like tldraw: wheel pans, pinch / cmd+wheel zooms, space+drag pans
        panOnScroll
        zoomOnScroll={false}
        zoomOnPinch
        zoomActivationKeyCode="Meta"
        zoomOnDoubleClick={false}
        panActivationKeyCode="Space"
        panOnDrag={tool === "hand" ? true : [1]}
        // selection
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
      >
        {grid && <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color="oklch(1 0 0 / 14%)" />}
      </ReactFlow>
      {preview && rect && <GesturePreview g={preview} ox={rect.left} oy={rect.top} />}
    </div>
  );
}

function GesturePreview({ g, ox, oy }: { g: Gesture; ox: number; oy: number }) {
  const x = Math.min(g.sx, g.cx) - ox;
  const y = Math.min(g.sy, g.cy) - oy;
  const w = Math.abs(g.cx - g.sx);
  const h = Math.abs(g.cy - g.sy);
  if (g.tool === "arrow") {
    return (
      <svg className="pointer-events-none absolute inset-0 h-full w-full">
        <line x1={g.sx - ox} y1={g.sy - oy} x2={g.cx - ox} y2={g.cy - oy} stroke="var(--sel)" strokeWidth={2} strokeDasharray="6 4" />
      </svg>
    );
  }
  return (
    <div
      className={`pointer-events-none absolute border border-[var(--sel)] ${g.tool === "ellipse" ? "rounded-[50%]" : g.tool === "area" ? "border-dashed bg-[var(--sel)]/10" : "rounded-md"}`}
      style={{ left: x, top: y, width: w, height: h }}
    />
  );
}

