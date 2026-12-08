import { elementBounds, union } from "./geometry";
import { newId } from "./make";
import { moved, type Op } from "./ops";
import { boxOf, type CanvasDoc, type CanvasElement, type FrameElement } from "./schema";

// Frames (GLOSSARY "Frame"): a `frame` element and `frameId` on each element in it. Pure functions
// over the document: the View's actions and the Agent's ops both build their ops here, so a user
// action and an Agent op give the same document. Membership follows the place: an element is in the
// open frame its center is in (when it is made or moved), and a frame takes what lies wholly inside
// it when it is made or resized. Frames do not nest, and pins are in no frame.

type Box = { x: number; y: number; w: number; h: number };
type Pt = { x: number; y: number };

/** Space around the elements a new frame wraps, in canvas px. */
export const FRAME_PAD = 32;
/** Size of a frame made by a click (no drag). */
export const FRAME_SIZE: [number, number] = [480, 320];
/** Space around the members of a subcanvas turned back into a frame, in canvas px. */
export const SUBCANVAS_PAD = 40;
/** Space around the members on a subcanvas card's map, in canvas px. */
const MAP_PAD = 24;

export const isFrame = (e: { type: string }): e is FrameElement => e.type === "frame";

/** The `frameId` of an element (also for an element of an unknown type). */
export const frameIdOf = (e: { id: string }): string | undefined =>
   (e as { frameId?: string }).frameId;

/** Whether an element can be in a frame: all but frames and pins. */
export const framable = (e: { type: string }) => e.type !== "frame" && e.type !== "pin";

/** The frame element `e` is in, or null (no `frameId`, or it names no frame). */
export function frameOf(doc: CanvasDoc, e: { id: string }): FrameElement | null {
   const id = frameIdOf(e);
   if (!id) return null;
   const f = doc.elements.find((x) => x.id === id);
   return f && isFrame(f) ? f : null;
}

/** The elements in frame `id`, in z-order. */
export const frameMembers = (doc: CanvasDoc, id: string): CanvasElement[] =>
   doc.elements.filter((e) => frameIdOf(e) === id && framable(e));

/**
 * The elements the board does not show, by id, with the collapsed frame each is folded into: the
 * members of collapsed frames, except those of frame `open` (shown over the board).
 */
export function foldedMembers(doc: CanvasDoc, open: string | null = null): Map<string, string> {
   const collapsed = new Set(
      doc.elements.flatMap((e) => (isFrame(e) && e.collapsed && e.id !== open ? [e.id] : [])),
   );
   const out = new Map<string, string>();
   if (!collapsed.size) return out;
   const byId = new Map(doc.elements.map((e) => [e.id, e]));
   for (const e of doc.elements) {
      const f = frameIdOf(e);
      if (f && collapsed.has(f) && framable(e) && staysIn(byId, e, f)) out.set(e.id, f);
   }
   return out;
}

/**
 * Whether member `e` of frame `f` folds into it with the rest: all but an arrow with an end bound
 * to an element outside `f`. Such an arrow is still drawn, to the card.
 */
function staysIn(byId: ReadonlyMap<string, CanvasElement>, e: CanvasElement, f: string): boolean {
   if (e.type !== "arrow") return true;
   return [e.from, e.to].every((end) => {
      if (!("element" in end) || end.element === f) return true;
      const to = byId.get(end.element);
      return !to || frameIdOf(to) === f;
   });
}

/** The collapsed frame `e` is folded into (see `foldedMembers`), or null. */
export function foldedInto(
   doc: CanvasDoc,
   e: CanvasElement,
   open: string | null = null,
): FrameElement | null {
   if (!framable(e)) return null;
   const f = frameOf(doc, e);
   if (!f?.collapsed || f.id === open) return null;
   return staysIn(new Map(doc.elements.map((x) => [x.id, x])), e, f.id) ? f : null;
}

/**
 * The box around the members of subcanvas `id` (a collapsed frame, GLOSSARY "Subcanvas"): the
 * elements folded into it, arrows as drawn inside it. Null when it has none (or is no subcanvas).
 */
export function subcanvasBounds(doc: CanvasDoc, id: string): Box | null {
   const folded = foldedMembers(doc);
   const fold = { open: id };
   let x0 = Infinity;
   let y0 = Infinity;
   let x1 = -Infinity;
   let y1 = -Infinity;
   for (const e of doc.elements) {
      if (folded.get(e.id) !== id) continue;
      const b = elementBounds(doc, e, undefined, fold);
      x0 = Math.min(x0, b.x);
      y0 = Math.min(y0, b.y);
      x1 = Math.max(x1, b.x + b.w);
      y1 = Math.max(y1, b.y + b.h);
   }
   return x0 === Infinity ? null : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Subcanvas `id` as a document of its own: the elements folded into it, in z-order, in its local
 * coordinates (the frame's top-left corner is 0, 0). Arrow points move with them; bound ends follow
 * their elements. The Agent reads and sees a subcanvas through it (`in`). Empty when `id` is no
 * subcanvas.
 */
export function subcanvasDoc(doc: CanvasDoc, id: string): CanvasDoc {
   const f = doc.elements.find((e) => e.id === id);
   if (!f || !isFrame(f) || !f.collapsed) return { ...doc, elements: [] };
   const folded = foldedMembers(doc);
   return {
      ...doc,
      elements: doc.elements.flatMap((e) =>
         folded.get(e.id) === id ? [moved(e, -f.x, -f.y)] : [],
      ),
   };
}

/**
 * The part of the board a subcanvas card's map shows: its members with some room, or the frame's
 * own box when it has none.
 */
export function mapBox(doc: CanvasDoc, f: FrameElement): Box {
   const b = subcanvasBounds(doc, f.id);
   if (!b) return { x: f.x, y: f.y, w: f.w, h: f.h };
   return { x: b.x - MAP_PAD, y: b.y - MAP_PAD, w: b.w + MAP_PAD * 2, h: b.h + MAP_PAD * 2 };
}

/**
 * The ops that turn subcanvas `id` back into a frame: the frame keeps its place, its members move
 * so their box starts `SUBCANVAS_PAD` inside its top-left corner, and it takes their size plus the
 * pad around. An empty subcanvas only opens (keeps its last size). No capture: what lies on the
 * board under the new box stays out.
 */
export function expandOps(doc: CanvasDoc, id: string): Op[] {
   const f = doc.elements.find((e) => e.id === id);
   if (!f || !isFrame(f) || !f.collapsed) return [];
   // The side chat pins on points and areas in it (`subcanvasPins`): the frame holds their spots
   // too, and they leave it (pins are in no plain frame; `collapseOps` takes them again by place).
   const pins = subcanvasPins(doc, id);
   const leave: Op[] = pins.map((p) => ({ op: "update", id: p.id, patch: {}, unset: ["frameId"] }));
   const boxes = [subcanvasBounds(doc, id), ...pins.flatMap(pinSpotBox)];
   const b = union(boxes.filter((x): x is Box => !!x));
   if (!b) return [{ op: "update", id, patch: {}, unset: ["collapsed"] }, ...leave];
   const w = Math.round(b.w + SUBCANVAS_PAD * 2);
   const h = Math.round(b.h + SUBCANVAS_PAD * 2);
   const ops: Op[] = [{ op: "update", id, patch: { w, h }, unset: ["collapsed"] }];
   const dx = Math.round(f.x + SUBCANVAS_PAD - b.x);
   const dy = Math.round(f.y + SUBCANVAS_PAD - b.y);
   const ids = [...frameMembers(doc, id), ...pins].map((e) => e.id);
   if ((dx || dy) && ids.length) ops.push({ op: "move", ids, dx, dy });
   return [...ops, ...leave];
}

/** A pin's point (as an empty box) or area; none for a pin on an element. */
function pinSpotBox(e: CanvasElement): Box[] {
   if (e.type !== "pin" || "element" in e.anchor) return [];
   const a = e.anchor;
   return ["area" in a ? a.area : { x: a.x, y: a.y, w: 0, h: 0 }];
}

/** Pins (side chats) on a point or an area that are in frame `id`: they have its `frameId`. */
const subcanvasPins = (doc: CanvasDoc, id: string) =>
   doc.elements.filter((e) => e.type === "pin" && frameIdOf(e) === id);

/**
 * The ops that turn frame `id` into a subcanvas: `collapsed`, and the side chat pins on a point or an
 * area inside the frame join it (`frameId`), so they show on its card and inside it. Empty when `id`
 * is no open frame.
 */
export function collapseOps(doc: CanvasDoc, id: string): Op[] {
   const f = doc.elements.find((e) => e.id === id);
   if (!f || !isFrame(f) || f.collapsed) return [];
   const ops: Op[] = [{ op: "update", id, patch: { collapsed: true } }];
   for (const e of doc.elements) {
      if (e.type !== "pin" || frameIdOf(e) || "element" in e.anchor) continue;
      const spot = "area" in e.anchor ? center(e.anchor.area) : e.anchor;
      if (contains(boxOf(f), spot)) ops.push({ op: "update", id: e.id, patch: { frameId: id } });
   }
   return ops;
}

const center = (b: Box): Pt => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const contains = (b: Box, p: Pt) =>
   p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
const within = (outer: Box, b: Box) =>
   b.x >= outer.x &&
   b.y >= outer.y &&
   b.x + b.w <= outer.x + outer.w &&
   b.y + b.h <= outer.y + outer.h;

/** The topmost open frame at canvas point `p` (not `except`), or null. */
export function frameAt(doc: CanvasDoc, p: Pt, except?: string): FrameElement | null {
   for (let i = doc.elements.length - 1; i >= 0; i--) {
      const e = doc.elements[i]!;
      if (isFrame(e) && !e.collapsed && e.id !== except && contains(boxOf(e), p)) return e;
   }
   return null;
}

/** The frame element `e` belongs in by its place: the open frame its center is in. */
export const frameByPlace = (doc: CanvasDoc, e: CanvasElement): string | null =>
   framable(e) ? (frameAt(doc, center(boxOf(e)))?.id ?? null) : null;

/** The op that puts `e` in frame `to` (null: in none), or null when it is there already. */
function setFrameOp(e: CanvasElement, to: string | null): Op | null {
   const cur = frameIdOf(e) ?? null;
   if (cur === to) return null;
   return to
      ? { op: "update", id: e.id, patch: { frameId: to } }
      : { op: "update", id: e.id, patch: {}, unset: ["frameId"] };
}

/**
 * The ops that put the elements `ids` in the frame their place says (after a move). Members of a
 * collapsed frame stay (they are not on the board), and so do frames and pins.
 */
export function refitOps(doc: CanvasDoc, ids: readonly string[]): Op[] {
   const want = new Set(ids);
   const ops: Op[] = [];
   for (const e of doc.elements) {
      if (!want.has(e.id) || !framable(e) || frameOf(doc, e)?.collapsed) continue;
      const op = setFrameOp(e, frameByPlace(doc, e));
      if (op) ops.push(op);
   }
   return ops;
}

/**
 * The ops after frame `id` was made, moved onto nothing new, or resized: elements wholly inside it
 * that are in no other open frame join it; members whose center is now outside it leave.
 */
export function captureOps(doc: CanvasDoc, id: string): Op[] {
   const f = doc.elements.find((e) => e.id === id);
   if (!f || !isFrame(f) || f.collapsed) return [];
   const box = boxOf(f);
   const ops: Op[] = [];
   for (const e of doc.elements) {
      if (!framable(e)) continue;
      const cur = frameIdOf(e);
      const b = boxOf(e);
      if (cur === id) {
         if (!contains(box, center(b))) ops.push(setFrameOp(e, null)!);
         continue;
      }
      const other = frameOf(doc, e);
      if (other && other.id !== id) continue;
      if (within(box, b)) ops.push(setFrameOp(e, id)!);
   }
   return ops;
}

/**
 * Create ops with `frameId` filled in by place for new elements that have none (a shape drawn, a
 * file dropped or elements pasted into a frame). Elements that name a frame keep it.
 */
export function placeCreates(doc: CanvasDoc, ops: readonly Op[]): Op[] {
   if (!doc.elements.some(isFrame)) return [...ops];
   return ops.map((op) => {
      if (op.op !== "create" || frameIdOf(op.element)) return op;
      const f = frameByPlace(doc, op.element);
      return f ? { ...op, element: { ...op.element, frameId: f } } : op;
   });
}

/** `ids` plus the members of the frames among them, in order, without duplicates. */
export function withMembers(doc: CanvasDoc, ids: readonly string[]): string[] {
   const frames = new Set(
      doc.elements.flatMap((e) => (isFrame(e) && ids.includes(e.id) ? [e.id] : [])),
   );
   if (!frames.size) return [...ids];
   const out = new Set(ids);
   for (const e of doc.elements) {
      const f = frameIdOf(e);
      if (f && frames.has(f) && framable(e)) out.add(e.id);
   }
   return [...out];
}

/** A new frame element in `box`. */
export function makeFrame(
   box: Box,
   opts: { name?: string; createdBy?: string; collapsed?: boolean } = {},
): FrameElement {
   return {
      id: newId("frame"),
      type: "frame",
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
      style: {},
      createdAt: Date.now(),
      createdBy: opts.createdBy ?? "user",
      name: opts.name ?? "Frame",
      ...(opts.collapsed ? { collapsed: true } : {}),
   };
}

/**
 * The ops that wrap the elements `ids` (frames and pins left out) in a new frame around them, with
 * `FRAME_PAD` around, and put them in it. Null when nothing can be wrapped.
 */
export function wrapOps(
   doc: CanvasDoc,
   ids: readonly string[],
   name?: string,
): { ops: Op[]; frame: FrameElement } | null {
   const want = new Set(ids);
   const els = doc.elements.filter((e) => want.has(e.id) && framable(e));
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
   const frame = makeFrame(
      {
         x: Math.round(x0 - FRAME_PAD),
         y: Math.round(y0 - FRAME_PAD),
         w: Math.round(x1 - x0 + FRAME_PAD * 2),
         h: Math.round(y1 - y0 + FRAME_PAD * 2),
      },
      { name },
   );
   const ops: Op[] = [{ op: "create", element: frame }];
   for (const e of els) {
      const op = setFrameOp(e, frame.id);
      if (op) ops.push(op);
   }
   return { ops, frame };
}

/**
 * How much of member box `b` lies outside its frame's box `f`, per side, for a CSS
 * `clip-path: inset(...)`; null when it lies wholly inside (nothing to clip).
 */
export function clipInset(f: Box, b: Box): string | null {
   const top = Math.max(0, f.y - b.y);
   const left = Math.max(0, f.x - b.x);
   const right = Math.max(0, b.x + b.w - (f.x + f.w));
   const bottom = Math.max(0, b.y + b.h - (f.y + f.h));
   if (!top && !left && !right && !bottom) return null;
   return `inset(${top}px ${right}px ${bottom}px ${left}px)`;
}
