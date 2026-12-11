import { createStore } from "../store";
import { record } from "../actions/recorder";
import type { Target } from "../actions/types";

export type ElType = "rect" | "note" | "text";
export type El = {
  id: string;
  type: ElType;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
};

export const COLORS = ["slate", "blue", "green", "amber", "red"] as const;

const initial: El[] = [
  { id: "r1", type: "rect", label: "Login", x: 40, y: 40, w: 130, h: 70, color: "blue" },
  { id: "r2", type: "rect", label: "Signup flow", x: 230, y: 60, w: 150, h: 70, color: "green" },
  { id: "r3", type: "rect", label: "Database", x: 80, y: 230, w: 140, h: 80, color: "amber" },
  { id: "n1", type: "note", label: "API notes", x: 280, y: 220, w: 140, h: 90, color: "slate" },
  { id: "t1", type: "text", label: "Auth overview", x: 60, y: 160, w: 140, h: 30, color: "slate" },
];

export const canvasStore = createStore<{ els: El[]; selected: string[] }>({
  els: initial,
  selected: [],
});

export const elTarget = (e: El): Target => ({ id: e.id, label: e.label, type: e.type });
const find = (id: string) => canvasStore.get().els.find((e) => e.id === id);

export function setSelection(ids: string[]) {
  const prev = canvasStore.get().selected;
  const same = prev.length === ids.length && prev.every((i) => ids.includes(i));
  if (same) return;
  for (const id of ids) {
    const e = find(id);
    if (e && !prev.includes(id)) record("el.select", elTarget(e));
  }
  for (const id of prev) {
    const e = find(id);
    if (e && !ids.includes(id)) record("el.deselect", elTarget(e));
  }
  canvasStore.set((s) => ({ ...s, selected: ids }));
}

export function moveEls(positions: Record<string, { x: number; y: number }>) {
  canvasStore.set((s) => ({
    ...s,
    els: s.els.map((e) => (positions[e.id] ? { ...e, ...positions[e.id] } : e)),
  }));
}

export function editLabel(id: string, label: string) {
  const e = find(id);
  if (!e || e.label === label) return;
  record("el.edit", elTarget(e), { before: e.label, after: label });
  canvasStore.set((s) => ({ ...s, els: s.els.map((x) => (x.id === id ? { ...x, label } : x)) }));
}

export function colorSelected(color: string) {
  const { els, selected } = canvasStore.get();
  for (const e of els) {
    if (selected.includes(e.id) && e.color !== color)
      record("el.color", elTarget(e), { from: e.color, to: color });
  }
  canvasStore.set((s) => ({
    ...s,
    els: s.els.map((e) => (s.selected.includes(e.id) ? { ...e, color } : e)),
  }));
}

export function deleteSelected() {
  const { els, selected } = canvasStore.get();
  for (const e of els) if (selected.includes(e.id)) record("el.delete", elTarget(e));
  canvasStore.set((s) => ({
    els: s.els.filter((e) => !s.selected.includes(e.id)),
    selected: [],
  }));
}
