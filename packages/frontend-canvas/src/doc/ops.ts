import { descendants, frameIdOf, frameTree, isFrame, isInside } from "./frames";
import { elementError } from "./parse";
import { anchorSpot, isMarker, PIN_SIZE, pinSpace } from "./pin";
import {
   type ArrowEnd,
   type CanvasDoc,
   type CanvasElement,
   centerOf,
   isArrow,
   isBound,
   type PinAnchor,
} from "./schema";

// Changes to a Canvas Document. The View and the Agent (`canvas_edit`) use the same ops. Applying an
// op gives the ops that undo it (its inverse), so undo keeps ops, not copies of the document.

export type Op =
   /** Adds an element at `index` in z-order (default: on top). */
   | { op: "create"; element: CanvasElement; index?: number }
   /** Sets fields of an element (not `id` or `type`); `unset` removes optional fields. */
   | { op: "update"; id: string; patch: Record<string, unknown>; unset?: string[] }
   /**
    * Moves elements by `dx`, `dy`: arrows move their loose ends, pins their point or area, frames
    * all elements in them, inner frames and their elements too.
    */
   | { op: "move"; ids: string[]; dx: number; dy: number }
   /** Points one end of an arrow at an element or a point. */
   | { op: "connect"; id: string; end: "from" | "to"; target: ArrowEnd }
   /**
    * Removes elements. Arrow ends and pins bound to them stay where the element was, as points; the
    * elements in a removed frame stay, in its parent frame (the nearest one that stays), or in none.
    * A comment on a removed element keeps its anchor (detached, so undo links it again) and stays
    * at its last spot: its box there, and `frameId` when that is in a subcanvas.
    */
   | { op: "delete"; ids: string[] }
   /** Moves elements in z-order, keeping their order: to the front, the back, or to `index` among the others. */
   | { op: "reorder"; ids: string[]; to: "front" | "back" | number };

/** An op that cannot apply: a missing or duplicate id, or a result that is not a valid element. */
export class OpError extends Error {
   constructor(message: string) {
      super(message);
      this.name = "OpError";
   }
}

export type Applied = { doc: CanvasDoc; inverse: Op[] };

const LOCKED = new Set(["id", "type"]);

const replaceAt = <T>(xs: readonly T[], i: number, x: T): T[] =>
   xs.map((y, j) => (j === i ? x : y));

function indexOf(doc: CanvasDoc, id: string): number {
   const i = doc.elements.findIndex((e) => e.id === id);
   if (i < 0) throw new OpError(`no element ${id}`);
   return i;
}

function checked(el: CanvasElement): CanvasElement {
   const error = elementError(el);
   if (error) throw new OpError(error);
   return el;
}

function shiftEnd(end: ArrowEnd, dx: number, dy: number): ArrowEnd {
   return isBound(end) ? end : { ...end, x: end.x + dx, y: end.y + dy };
}

function shiftAnchor(a: PinAnchor, dx: number, dy: number): PinAnchor {
   if (isBound(a)) return a;
   if ("area" in a) return { ...a, area: { ...a.area, x: a.area.x + dx, y: a.area.y + dy } };
   return { ...a, x: a.x + dx, y: a.y + dy };
}

/** `el` moved by `dx`, `dy`: an arrow's loose ends and a pin's point or area too (bound ones follow). */
export function moved(el: CanvasElement, dx: number, dy: number): CanvasElement {
   const next = { ...el, x: el.x + dx, y: el.y + dy };
   if (next.type === "arrow")
      return { ...next, from: shiftEnd(next.from, dx, dy), to: shiftEnd(next.to, dx, dy) };
   if (isMarker(next)) return { ...next, anchor: shiftAnchor(next.anchor, dx, dy) };
   return next;
}

/**
 * A comment whose element goes: the patch that keeps it at its last spot (the element's top-right
 * corner, in the element's subcanvas when it is in one), and the update that undoes it.
 */
/** `keep` maps the comment's space to the frame it stays in (its space may be deleted with it). */
function detach(
   doc: CanvasDoc,
   c: CanvasElement & { type: "comment" },
   keep: (space: string) => string | undefined,
) {
   const space = pinSpace(doc, c);
   const spot = anchorSpot(doc, c.anchor, undefined, space) ?? { x: c.x, y: c.y + c.h };
   const patch: Record<string, unknown> = {
      x: spot.x,
      y: spot.y - PIN_SIZE,
      w: PIN_SIZE,
      h: PIN_SIZE,
      ...(space && keep(space) ? { frameId: keep(space) } : {}),
   };
   const prev = c as Record<string, unknown>;
   const restore: Record<string, unknown> = {};
   const unset: string[] = [];
   for (const k of Object.keys(patch))
      if (Object.hasOwn(prev, k)) restore[k] = prev[k];
      else unset.push(k);
   const inverse: Op = {
      op: "update",
      id: c.id,
      patch: restore,
      ...(unset.length ? { unset } : {}),
   };
   return { patch, inverse };
}

/** Applies one op; throws `OpError` when it cannot. */
export function applyOp(doc: CanvasDoc, op: Op): Applied {
   const els = doc.elements;
   switch (op.op) {
      case "create": {
         if (els.some((e) => e.id === op.element.id))
            throw new OpError(`an element ${op.element.id} exists`);
         const el = checked(op.element);
         const at = Math.max(0, Math.min(op.index ?? els.length, els.length));
         return {
            doc: { ...doc, elements: [...els.slice(0, at), el, ...els.slice(at)] },
            inverse: [{ op: "delete", ids: [el.id] }],
         };
      }
      case "update": {
         const i = indexOf(doc, op.id);
         const old = els[i]!;
         const to = op.patch.frameId;
         if (isFrame(old) && typeof to === "string" && (to === op.id || isInside(doc, to, op.id)))
            throw new OpError(`frame ${op.id} cannot be put in itself or a frame in it (${to})`);
         const prev = old as Record<string, unknown>;
         const next: Record<string, unknown> = { ...prev };
         const restore: Record<string, unknown> = {};
         const unset: string[] = [];
         const keys = [...Object.keys(op.patch), ...(op.unset ?? [])];
         for (const k of keys) {
            if (LOCKED.has(k)) throw new OpError(`${k} cannot change`);
            if (Object.hasOwn(prev, k)) restore[k] = prev[k];
            else unset.push(k);
         }
         for (const k of op.unset ?? []) delete next[k];
         Object.assign(next, op.patch);
         const el = checked(next as CanvasElement);
         return {
            doc: { ...doc, elements: replaceAt(els, i, el) },
            inverse: [
               { op: "update", id: op.id, patch: restore, ...(unset.length ? { unset } : {}) },
            ],
         };
      }
      case "move": {
         const ids = new Set(op.ids);
         for (const id of ids) indexOf(doc, id);
         // A frame carries all elements in it, and the side chat pins of a subcanvas (the inverse,
         // moving the frame back, carries them back).
         const frames = new Set(els.flatMap((e) => (isFrame(e) && ids.has(e.id) ? [e.id] : [])));
         for (const f of [...frames])
            for (const d of descendants(doc, f)) {
               ids.add(d);
               frames.add(d);
            }
         if (frames.size)
            for (const e of els) {
               const f = frameIdOf(e);
               if (f && frames.has(f) && isMarker(e)) ids.add(e.id);
            }
         return {
            doc: { ...doc, elements: els.map((e) => (ids.has(e.id) ? moved(e, op.dx, op.dy) : e)) },
            inverse: [{ op: "move", ids: op.ids, dx: -op.dx, dy: -op.dy }],
         };
      }
      case "connect": {
         const i = indexOf(doc, op.id);
         const arrow = els[i]!;
         if (!isArrow(arrow)) throw new OpError(`${op.id} is not an arrow`);
         if (isBound(op.target)) {
            if (op.target.element === op.id) throw new OpError("an arrow cannot point to itself");
            indexOf(doc, op.target.element);
         }
         const old = arrow[op.end];
         return {
            doc: {
               ...doc,
               elements: replaceAt(els, i, checked({ ...arrow, [op.end]: op.target })),
            },
            inverse: [{ op: "connect", id: op.id, end: op.end, target: old }],
         };
      }
      case "delete": {
         const gone = new Set(op.ids);
         for (const id of gone) indexOf(doc, id);
         const restore: Op[] = [];
         const rebind: Op[] = [];
         const byId = new Map(els.map((e) => [e.id, e]));
         const loose = <T extends ArrowEnd | PinAnchor>(end: T): T | { x: number; y: number } =>
            isBound(end) && gone.has(end.element) ? centerOf(byId.get(end.element)!) : end;
         const elements: CanvasElement[] = [];
         const unframe: Op[] = [];
         // Members of a removed frame go to the nearest frame above it that stays, or to none.
         const { parent } = frameTree(doc);
         const stays = (f: string, e: CanvasElement) => {
            if (parent.get(e.id) !== f) return undefined;
            let p = parent.get(f);
            while (p && gone.has(p)) p = parent.get(p);
            return p;
         };
         els.forEach((e, index) => {
            if (gone.has(e.id)) {
               restore.push({ op: "create", element: e, index });
               return;
            }
            const f = frameIdOf(e);
            if (f && gone.has(f)) {
               unframe.push({ op: "update", id: e.id, patch: { frameId: f } });
               const up = stays(f, e);
               const { frameId: _, ...rest } = e as CanvasElement & { frameId?: string };
               e = (up ? { ...rest, frameId: up } : rest) as CanvasElement;
            }
            if (e.type === "arrow") {
               const from = loose(e.from);
               const to = loose(e.to);
               if (from !== e.from)
                  rebind.push({ op: "connect", id: e.id, end: "from", target: e.from });
               if (to !== e.to) rebind.push({ op: "connect", id: e.id, end: "to", target: e.to });
               elements.push(from === e.from && to === e.to ? e : { ...e, from, to });
            } else if (e.type === "comment" && isBound(e.anchor) && gone.has(e.anchor.element)) {
               // Its subcanvas may go too: then the nearest frame above it that stays, or none.
               const { patch, inverse } = detach(doc, e, (s) => {
                  let p: string | undefined = s;
                  while (p && gone.has(p)) p = parent.get(p);
                  return p;
               });
               rebind.push(inverse);
               elements.push({ ...e, ...patch } as CanvasElement);
            } else if (e.type === "pin" && loose(e.anchor) !== e.anchor) {
               rebind.push({ op: "update", id: e.id, patch: { anchor: e.anchor } });
               elements.push({ ...e, anchor: loose(e.anchor) });
            } else elements.push(e);
         });
         return { doc: { ...doc, elements }, inverse: [...restore, ...rebind, ...unframe] };
      }
      case "reorder": {
         const ids = new Set(op.ids);
         const picked: CanvasElement[] = [];
         const rest: CanvasElement[] = [];
         const inverse: Op[] = [];
         els.forEach((e, index) => {
            if (!ids.has(e.id)) return rest.push(e);
            picked.push(e);
            inverse.push({ op: "reorder", ids: [e.id], to: index });
         });
         if (picked.length !== ids.size) for (const id of ids) indexOf(doc, id);
         // Undo: all picked on top, then each back to its old index, lowest first.
         inverse.unshift({ op: "reorder", ids: picked.map((e) => e.id), to: "front" });
         const at =
            op.to === "front"
               ? rest.length
               : op.to === "back"
                 ? 0
                 : Math.max(0, Math.min(op.to, rest.length));
         return {
            doc: { ...doc, elements: [...rest.slice(0, at), ...picked, ...rest.slice(at)] },
            inverse,
         };
      }
   }
}

/**
 * Applies a group of ops in order. Strict (default): all or nothing, the first op that cannot apply
 * throws `OpError`. `lenient`: skips ops that cannot apply, for ops replayed on a document that
 * changed meanwhile (undo after a reload, local changes after a write conflict). `inverse` undoes
 * the whole group.
 */
export function applyOps(doc: CanvasDoc, ops: Op[], opts: { lenient?: boolean } = {}): Applied {
   let cur = doc;
   const inverses: Op[][] = [];
   for (const [i, op] of ops.entries()) {
      try {
         const r = applyOp(cur, op);
         cur = r.doc;
         inverses.push(r.inverse);
      } catch (e) {
         if (opts.lenient && e instanceof OpError) continue;
         if (e instanceof OpError && ops.length > 1) throw new OpError(`op ${i}: ${e.message}`);
         throw e;
      }
   }
   return { doc: cur, inverse: inverses.reverse().flat() };
}
