import { useSyncExternalStore } from "react";
import {
  type ArrowEnd,
  type BoxShape,
  DEFAULT_STYLE,
  type Doc,
  isArrow,
  isBound,
  newId,
  seedDoc,
  type Shape,
  type StyleDefaults,
} from "./doc";

export type Tool = "select" | "hand" | "rect" | "ellipse" | "text" | "arrow" | "markdown" | "terminal" | "area";

type State = {
  doc: Doc;
  selection: string[];
  tool: Tool;
  /** Shape in edit / interact mode (label or text editing, markdown or terminal typing). */
  editingId: string | null;
  past: Doc[];
  future: Doc[];
  style: StyleDefaults;
  debug: boolean;
  grid: boolean;
  /** Shape highlighted as a drop target while dragging an arrow end. */
  hoverTarget: string | null;
  areaResult: { inside: string[]; touching: string[] } | null;
  /** Bumped when a measured size changes, so arrows re-render. */
  measureTick: number;
};

const STORAGE_KEY = "rf-canvas-spike:doc";

function loadDoc(): Doc {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const doc = JSON.parse(raw) as Doc;
      if (doc.version === 1 && Array.isArray(doc.shapes)) return doc;
    }
  } catch {
    // fall through to seed
  }
  return seedDoc();
}

let state: State = {
  doc: loadDoc(),
  selection: [],
  tool: "select",
  editingId: null,
  past: [],
  future: [],
  style: DEFAULT_STYLE,
  debug: false,
  grid: false,
  hoverTarget: null,
  areaResult: null,
  measureTick: 0,
};

const listeners = new Set<() => void>();
export const getState = () => state;

export function setState(patch: Partial<State>) {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useStore<T>(selector: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state));
}

// ---- persistence ---------------------------------------------------------

let saveTimer: number | undefined;
let lastSaved = state.doc;
subscribe(() => {
  if (state.doc === lastSaved) return;
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    lastSaved = state.doc;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.doc));
  }, 250);
});

export function resetDoc() {
  record();
  setState({ doc: seedDoc(), selection: [], editingId: null });
}

// ---- measured sizes (filled from React Flow dimension changes) ------------

/** Rendered size per shape. Needed for auto-sized text, which has no stored height. */
export const measured = new Map<string, { w: number; h: number }>();

export function boxOf(s: BoxShape): { x: number; y: number; w: number; h: number } {
  const m = measured.get(s.id);
  if (s.type === "text") return { x: s.x, y: s.y, w: s.w ?? m?.w ?? 20, h: m?.h ?? 30 };
  return { x: s.x, y: s.y, w: s.w, h: s.h };
}

export const centerOf = (s: BoxShape) => {
  const b = boxOf(s);
  return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
};

// ---- history ---------------------------------------------------------------

/** Push the current doc on the undo stack. Call once before a gesture (drag, resize, typing). */
export function record() {
  setState({ past: [...state.past.slice(-199), state.doc], future: [] });
}

export function updateDoc(fn: (doc: Doc) => Doc, opts: { record?: boolean } = {}) {
  if (opts.record ?? true) record();
  setState({ doc: fn(state.doc) });
}

export function updateShape(id: string, patch: Partial<Shape>, opts: { record?: boolean } = {}) {
  updateDoc((d) => ({ ...d, shapes: d.shapes.map((s) => (s.id === id ? ({ ...s, ...patch } as Shape) : s)) }), opts);
}

function restore(doc: Doc) {
  const ids = new Set(doc.shapes.map((s) => s.id));
  setState({ doc, selection: state.selection.filter((id) => ids.has(id)), editingId: null });
}

export function undo() {
  const prev = state.past.at(-1);
  if (!prev) return;
  setState({ past: state.past.slice(0, -1), future: [state.doc, ...state.future] });
  restore(prev);
}

export function redo() {
  const next = state.future[0];
  if (!next) return;
  setState({ future: state.future.slice(1), past: [...state.past, state.doc] });
  restore(next);
}

// ---- selection & editing ---------------------------------------------------

export const select = (ids: string[]) => setState({ selection: ids });
export const setTool = (tool: Tool) => setState({ tool, editingId: null, ...(tool === "select" ? {} : { selection: [] }) });

export function startEditing(id: string) {
  record();
  setState({ editingId: id, selection: [id] });
}

export function stopEditing() {
  const id = state.editingId;
  if (!id) return;
  setState({ editingId: null });
  // tldraw removes empty text shapes when you leave them.
  const s = state.doc.shapes.find((x) => x.id === id);
  if (s?.type === "text" && !s.text.trim()) {
    deleteShapes([id], { record: false });
  }
}

// ---- delete / order / clipboard ---------------------------------------------

/** Remove shapes. Arrows bound to removed shapes keep a loose end where the shape was. */
export function deleteShapes(ids: string[], opts: { record?: boolean } = {}) {
  const gone = new Set(ids);
  updateDoc((d) => {
    const byId = new Map(d.shapes.map((s) => [s.id, s]));
    const unbind = (e: ArrowEnd): ArrowEnd => {
      if (!isBound(e) || !gone.has(e.shape)) return e;
      const target = byId.get(e.shape);
      return target && !isArrow(target) ? centerOf(target) : { x: 0, y: 0 };
    };
    return {
      ...d,
      shapes: d.shapes
        .filter((s) => !gone.has(s.id))
        .map((s) => (isArrow(s) ? { ...s, from: unbind(s.from), to: unbind(s.to) } : s)),
    };
  }, opts);
  setState({ selection: state.selection.filter((id) => !gone.has(id)) });
}

export const deleteSelection = () => state.selection.length && deleteShapes(state.selection);

export function reorder(where: "front" | "back") {
  const sel = new Set(state.selection);
  if (!sel.size) return;
  updateDoc((d) => {
    const picked = d.shapes.filter((s) => sel.has(s.id));
    const rest = d.shapes.filter((s) => !sel.has(s.id));
    return { ...d, shapes: where === "front" ? [...rest, ...picked] : [...picked, ...rest] };
  });
}

let clipboard: Shape[] = [];
let pasteCount = 0;

export function copy() {
  const sel = new Set(state.selection);
  clipboard = structuredClone(state.doc.shapes.filter((s) => sel.has(s.id)));
  pasteCount = 0;
  navigator.clipboard?.writeText(JSON.stringify({ shapes: clipboard }, null, 2)).catch(() => {});
}

export function paste() {
  if (!clipboard.length) return;
  pasteCount++;
  const off = 24 * pasteCount;
  const idMap = new Map(clipboard.map((s) => [s.id, newId(s.type)]));
  const byId = new Map(state.doc.shapes.map((s) => [s.id, s]));
  const remapEnd = (e: ArrowEnd): ArrowEnd => {
    if (!isBound(e)) return { x: e.x + off, y: e.y + off };
    const mapped = idMap.get(e.shape);
    if (mapped) return { shape: mapped };
    const t = byId.get(e.shape);
    if (t && !isArrow(t)) {
      const c = centerOf(t);
      return { x: c.x + off, y: c.y + off };
    }
    return { x: off, y: off };
  };
  const copies: Shape[] = clipboard.map((s) => {
    const id = idMap.get(s.id)!;
    if (isArrow(s)) return { ...s, id, from: remapEnd(s.from), to: remapEnd(s.to) };
    return { ...s, id, x: s.x + off, y: s.y + off };
  });
  updateDoc((d) => ({ ...d, shapes: [...d.shapes, ...copies] }));
  select(copies.map((s) => s.id));
}

export function duplicate() {
  copy();
  paste();
}

export function addShape(shape: Shape) {
  updateDoc((d) => ({ ...d, shapes: [...d.shapes, shape] }));
}

// ---- styles ----------------------------------------------------------------

/** Apply a style to the selection (where the shape has that prop) and keep it as default for new shapes. */
export function applyStyle(patch: Partial<StyleDefaults> & { bend?: number; head?: "end" | "both" | "none" }) {
  const stylePatch: Partial<StyleDefaults> = { ...patch };
  delete (stylePatch as { bend?: number }).bend;
  delete (stylePatch as { head?: string }).head;
  setState({ style: { ...state.style, ...stylePatch } });
  const sel = new Set(state.selection);
  if (!sel.size) return;
  updateDoc((d) => ({
    ...d,
    shapes: d.shapes.map((s) => {
      if (!sel.has(s.id)) return s;
      const next: Record<string, unknown> = { ...s };
      for (const [k, v] of Object.entries(patch)) if (k in s && v !== undefined) next[k] = v;
      return next as Shape;
    }),
  }));
}

/** After a custom drag, the browser fires a click on the pane, which would clear the selection. Eat it. */
export function swallowNextClick() {
  const eat = (e: MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
  };
  window.addEventListener("click", eat, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", eat, { capture: true }), 0);
}

// Debug handle for the console and for agents: __store.getState().doc, __store.updateDoc(...)
(window as unknown as { __store: unknown }).__store = { getState, setState, updateDoc, select, undo, redo };
