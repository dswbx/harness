import { newId } from "./make";
import { type Op, OpError } from "./ops";
import { isMarker } from "./pin";
import {
   boxOf,
   type CanvasDoc,
   type CanvasElement,
   clampTaskSize,
   drawnSize,
   isArrow,
   isBound,
} from "./schema";

// Groups (GLOSSARY "Group"): `groups?: string[]` on every element, innermost first. Pure functions
// over the document: the View's shortcuts and the Agent's `group`/`ungroup` ops both build their ops
// here, so a user action and an Agent op give the same document.

type Box = { x: number; y: number; w: number; h: number };

/** The Groups of an element, innermost first (also for an element of an unknown type). */
export const groupsOf = (e: { id: string }): readonly string[] =>
   (e as { groups?: string[] }).groups ?? [];

/** The elements in Group `id` (at any depth), in z-order. */
export const membersOf = (doc: CanvasDoc, id: string): CanvasElement[] =>
   doc.elements.filter((e) => groupsOf(e).includes(id));

/**
 * The Group a click on `e` selects: the outermost one, or, drilled into Group `drill` (when `e` is in
 * it), the next inner one. Null: the element itself.
 */
export function topGroup(e: { id: string }, drill: string | null): string | null {
   const gs = groupsOf(e);
   if (!gs.length) return null;
   const i = drill ? gs.indexOf(drill) : -1;
   if (i >= 0) return i === 0 ? null : gs[i - 1]!;
   return gs[gs.length - 1]!;
}

/**
 * `ids` plus every member of the Groups they select (see `topGroup`), in order, without duplicates.
 * Ids that are not in the document are kept as they are.
 */
export function expandSelection(
   doc: CanvasDoc,
   ids: readonly string[],
   drill: string | null,
): string[] {
   const byId = new Map(doc.elements.map((e) => [e.id, e]));
   const out = new Set<string>();
   const done = new Set<string>();
   for (const id of ids) {
      out.add(id);
      const el = byId.get(id);
      const g = el ? topGroup(el, drill) : null;
      if (!g || done.has(g)) continue;
      done.add(g);
      for (const m of membersOf(doc, g)) out.add(m.id);
   }
   return [...out];
}

/** The Groups a selection selects (one per `topGroup`), in order. */
export function selectedGroups(
   doc: CanvasDoc,
   ids: readonly string[],
   drill: string | null,
): string[] {
   const byId = new Map(doc.elements.map((e) => [e.id, e]));
   const out = new Set<string>();
   for (const id of ids) {
      const el = byId.get(id);
      const g = el ? topGroup(el, drill) : null;
      if (g) out.add(g);
   }
   return [...out];
}

/** The union of the boxes of `els` (`boxOf`; arrows: their bounds), or null for none. */
export function boundsOf(els: readonly CanvasElement[]): Box | null {
   if (!els.length) return null;
   let x0 = Infinity;
   let y0 = Infinity;
   let x1 = -Infinity;
   let y1 = -Infinity;
   for (const e of els) {
      const b = boxOf(e);
      x0 = Math.min(x0, b.x);
      y0 = Math.min(y0, b.y);
      x1 = Math.max(x1, b.x + b.w);
      y1 = Math.max(y1, b.y + b.h);
   }
   return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * The ops that group `ids` (2 or more elements, no pins) into a new Group `id`: the id goes last in
 * each member's `groups` (the new Group is the outermost), and the members become contiguous in
 * z-order at the topmost member's place. One change: apply the ops together. Throws `OpError`.
 */
export function groupOps(
   doc: CanvasDoc,
   ids: readonly string[],
   id: string = newId("group"),
): { ops: Op[]; id: string } {
   const want = new Set(ids);
   for (const w of want)
      if (!doc.elements.some((e) => e.id === w)) throw new OpError(`no element ${w}`);
   const members = doc.elements.filter((e) => want.has(e.id));
   const marker = members.find(isMarker);
   if (marker) throw new OpError(`a ${marker.type} cannot be grouped`);
   if (members.length < 2) throw new OpError("a group needs 2 or more elements");
   if (doc.elements.some((e) => groupsOf(e).includes(id)))
      throw new OpError(`a group ${id} exists`);
   const ops: Op[] = members.map((e) => ({
      op: "update",
      id: e.id,
      patch: { groups: [...groupsOf(e), id] },
   }));
   // Contiguous at the topmost member's place: its index among the others.
   let top = -1;
   doc.elements.forEach((e, i) => {
      if (want.has(e.id)) top = i;
   });
   const at = doc.elements.slice(0, top).filter((e) => !want.has(e.id)).length;
   const first = doc.elements.findIndex((e) => want.has(e.id));
   const contiguous = top - first + 1 === members.length;
   if (!contiguous) ops.push({ op: "reorder", ids: members.map((e) => e.id), to: at });
   return { ops, id };
}

/** The ops that dissolve Group `id`: its id leaves every member's `groups`. Throws `OpError`. */
export function ungroupOps(doc: CanvasDoc, id: string): Op[] {
   const members = membersOf(doc, id);
   if (!members.length) throw new OpError(`no group ${id}`);
   return members.map((e): Op => {
      const rest = groupsOf(e).filter((g) => g !== id);
      return rest.length
         ? { op: "update", id: e.id, patch: { groups: rest } }
         : { op: "update", id: e.id, patch: {}, unset: ["groups"] };
   });
}

/**
 * The box after dragging handle (`hx`, `hy`: -1 left/top, 1 right/bottom, 0 none) of `b0` by (`dx`,
 * `dy`); the opposite side stays. At least `min` px. `keepRatio`: the other axis scales as well (a
 * corner: by the larger scale; an edge: around the middle).
 */
export function resizeBox(
   b0: Box,
   hx: -1 | 0 | 1,
   hy: -1 | 0 | 1,
   dx: number,
   dy: number,
   keepRatio: boolean,
   min = 8,
): Box {
   let w = hx === 0 ? b0.w : Math.max(min, b0.w + hx * dx);
   let h = hy === 0 ? b0.h : Math.max(min, b0.h + hy * dy);
   if (keepRatio && b0.w > 0 && b0.h > 0) {
      const sx = w / b0.w;
      const sy = h / b0.h;
      const s = hx === 0 ? sy : hy === 0 ? sx : Math.max(sx, sy);
      w = Math.max(min, b0.w * s);
      h = Math.max(min, b0.h * s);
   }
   const x = hx === -1 ? b0.x + b0.w - w : hx === 0 ? b0.x + (b0.w - w) / 2 : b0.x;
   const y = hy === -1 ? b0.y + b0.h - h : hy === 0 ? b0.y + (b0.h - h) / 2 : b0.y;
   return { x, y, w, h };
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/**
 * The ops that scale `els` from box `from` to box `to`, proportionally: `x`, `y`, `w`, `h` (a text:
 * `x`, `y`, and `w` when it has one; `h` follows its content), loose arrow ends (bound ends follow
 * their element). A task card scales its drawn size and is held to `TASK_CARD_LIMITS`; its top left
 * scales as any element's. Computed from the elements as given, so repeated calls during a drag do
 * not add up.
 */
export function scaleOps(els: readonly CanvasElement[], from: Box, to: Box): Op[] {
   const sx = from.w > 0 ? to.w / from.w : 1;
   const sy = from.h > 0 ? to.h / from.h : 1;
   const px = (x: number) => r2(to.x + (x - from.x) * sx);
   const py = (y: number) => r2(to.y + (y - from.y) * sy);
   return els.map((e): Op => {
      const patch: Record<string, unknown> = { x: px(e.x), y: py(e.y) };
      if (isArrow(e)) {
         patch.w = r2(e.w * sx);
         patch.h = r2(e.h * sy);
         for (const end of ["from", "to"] as const) {
            const v = e[end];
            if (!isBound(v)) patch[end] = { x: px(v.x), y: py(v.y) };
         }
         return { op: "update", id: e.id, patch };
      }
      if (e.type === "text") {
         if (e.w > 0) patch.w = Math.max(1, Math.round(e.w * sx));
         return { op: "update", id: e.id, patch };
      }
      if (e.type === "task") {
         const d = drawnSize(e);
         [patch.w, patch.h] = clampTaskSize(Math.round(d.w * sx), Math.round(d.h * sy));
         return { op: "update", id: e.id, patch };
      }
      patch.w = Math.max(1, Math.round(e.w * sx));
      patch.h = Math.max(1, Math.round(e.h * sy));
      if (e.measured)
         patch.measured = { w: Math.round(e.measured.w * sx), h: Math.round(e.measured.h * sy) };
      return { op: "update", id: e.id, patch };
   });
}
