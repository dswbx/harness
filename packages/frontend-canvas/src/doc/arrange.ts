import { FRAME_PAD, frameOf } from "./frames";
import { type Box, elementBounds, type Fold, type Sizes, union } from "./geometry";
import { expandSelection, topGroup } from "./groups";
import type { Op } from "./ops";
import { isMarker } from "./pin";
import { type CanvasDoc, type CanvasElement, isArrow, isBound } from "./schema";

// Align and distribute (the style panel's Arrange section, the element menu's Align submenu, the
// Agent's align and distribute ops). Pure functions over the document: they build `move` ops, so a
// user action and an Agent op give the same document.

export type AlignTo = "left" | "center" | "right" | "top" | "middle" | "bottom";
export type Axis = "x" | "y";
export type Arrange = { align: AlignTo } | { distribute: Axis };

export const ALIGN_TO: readonly AlignTo[] = ["left", "center", "right", "top", "middle", "bottom"];
export const AXES: readonly Axis[] = ["x", "y"];

export type ArrangeOpts = { drill?: string | null; sizes?: Sizes; fold?: Fold };

/** What moves as one: an element, or the selected Group. */
type Unit = { ids: string[]; els: CanvasElement[] };
type Placed = Unit & { box: Box };

/**
 * Whether `e` moves by itself: not a pin (it follows its element), not an arrow with a bound end
 * (it follows its elements), not inside a frame that also moves (the frame carries it).
 */
function movable(doc: CanvasDoc, e: CanvasElement, moving: ReadonlySet<string>): boolean {
   if (isMarker(e)) return false;
   if (isArrow(e) && (isBound(e.from) || isBound(e.to))) return false;
   for (let f = frameOf(doc, e); f; f = frameOf(doc, f)) if (moving.has(f.id)) return false;
   return true;
}

/** The units of selection `ids`: each element alone, or with the Group it selects. */
function unitsOf(doc: CanvasDoc, ids: readonly string[], o: ArrangeOpts): Unit[] {
   const drill = o.drill ?? null;
   const all = new Set(expandSelection(doc, ids, drill));
   const els = doc.elements.filter((e) => all.has(e.id) && movable(doc, e, all));
   const byKey = new Map<string, CanvasElement[]>();
   for (const e of els) {
      const k = topGroup(e, drill) ?? e.id;
      byKey.set(k, [...(byKey.get(k) ?? []), e]);
   }
   return [...byKey.values()].map((els) => ({ ids: els.map((e) => e.id), els }));
}

const placed = (doc: CanvasDoc, units: Unit[], o: ArrangeOpts): Placed[] =>
   units.map((u) => ({
      ...u,
      box: union(u.els.map((e) => elementBounds(doc, e, o.sizes, o.fold)))!,
   }));

/** The open frame all of `unit` is in, or null. */
function frameAround(doc: CanvasDoc, unit: Unit) {
   const fs = new Set(unit.ids.map((id) => frameOf(doc, { id })?.id ?? null));
   if (fs.size !== 1) return null;
   const f = frameOf(doc, { id: unit.ids[0]! });
   return f && !f.collapsed ? f : null;
}

/** The frame one unit aligns to: the open frame it is in; null with 2+ units or none. */
const soleFrame = (doc: CanvasDoc, units: Unit[]) =>
   units.length === 1 ? frameAround(doc, units[0]!) : null;

/** The box to align to: the units' box, or, for one unit in a frame, the frame inside its padding. */
function referenceBox(doc: CanvasDoc, units: Placed[]): Box | null {
   if (units.length >= 2) return union(units.map((u) => u.box));
   const f = soleFrame(doc, units);
   if (!f) return null;
   const pad = Math.min(FRAME_PAD, f.w / 2, f.h / 2);
   return { x: f.x + pad, y: f.y + pad, w: f.w - pad * 2, h: f.h - pad * 2 };
}

/** Whether `how` can run on selection `ids`: align needs 2 units (or 1 in a frame), distribute 3. */
export function canArrange(
   doc: CanvasDoc,
   ids: readonly string[],
   how: "align" | "distribute",
   o: ArrangeOpts = {},
): boolean {
   if (!ids.length) return false;
   const units = unitsOf(doc, ids, o);
   if (how === "distribute") return units.length >= 3;
   return units.length >= 2 || soleFrame(doc, units) !== null;
}

function alignDelta(b: Box, ref: Box, to: AlignTo): { dx: number; dy: number } {
   switch (to) {
      case "left":
         return { dx: ref.x - b.x, dy: 0 };
      case "center":
         return { dx: ref.x + ref.w / 2 - (b.x + b.w / 2), dy: 0 };
      case "right":
         return { dx: ref.x + ref.w - (b.x + b.w), dy: 0 };
      case "top":
         return { dx: 0, dy: ref.y - b.y };
      case "middle":
         return { dx: 0, dy: ref.y + ref.h / 2 - (b.y + b.h / 2) };
      case "bottom":
         return { dx: 0, dy: ref.y + ref.h - (b.y + b.h) };
   }
}

/**
 * The `move` ops that align or distribute selection `ids` (one per unit that moves; none when it
 * cannot run or nothing moves). Align: to the units' box, or one unit to its frame. Distribute: the
 * first and last unit along `axis` stay, the others move so the gaps between them are equal.
 */
export function arrangeOps(
   doc: CanvasDoc,
   ids: readonly string[],
   how: Arrange,
   o: ArrangeOpts = {},
): Op[] {
   const units = placed(doc, unitsOf(doc, ids, o), o);
   const deltas = new Map<Placed, { dx: number; dy: number }>();
   if ("align" in how) {
      const ref = referenceBox(doc, units);
      if (!ref) return [];
      for (const u of units) deltas.set(u, alignDelta(u.box, ref, how.align));
   } else {
      if (units.length < 3) return [];
      const [p, d] = how.distribute === "x" ? (["x", "w"] as const) : (["y", "h"] as const);
      const sorted = [...units].sort((a, b) => a.box[p] - b.box[p] || a.box[d] - b.box[d]);
      const first = sorted[0]!.box;
      const end = Math.max(...sorted.map((u) => u.box[p] + u.box[d]));
      const total = sorted.reduce((n, u) => n + u.box[d], 0);
      const gap = (end - first[p] - total) / (sorted.length - 1);
      let at = first[p];
      for (const u of sorted) {
         const shift = at - u.box[p];
         deltas.set(u, p === "x" ? { dx: shift, dy: 0 } : { dx: 0, dy: shift });
         at += u.box[d] + gap;
      }
   }
   const ops: Op[] = [];
   for (const [u, { dx, dy }] of deltas) {
      const rx = Math.round(dx);
      const ry = Math.round(dy);
      if (rx || ry) ops.push({ op: "move", ids: u.ids, dx: rx, dy: ry });
   }
   return ops;
}

/** The ids `ops` (from `arrangeOps`) move. */
export const movedIds = (ops: readonly Op[]): string[] =>
   ops.flatMap((o) => (o.op === "move" ? o.ids : []));
