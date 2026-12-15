import { elementBounds, union } from "./geometry";
import { newId } from "./make";
import { moved, type Op } from "./ops";
import { freeAnchor, isMarker } from "./pin";
import { boxOf, type CanvasDoc, type CanvasElement, type FrameElement } from "./schema";

// Frames (GLOSSARY "Frame"): a `frame` element and `frameId` on each element in it. Pure functions
// over the document: the View's actions and the Agent's ops both build their ops here, so a user
// action and an Agent op give the same document. Membership follows the place: an element is in the
// deepest open frame its center is in (when it is made or moved), and a frame takes what lies wholly
// inside it when it is made or resized. Frames nest (ADR 0044): they form a tree. A subcanvas holds
// no subcanvas. Pins are in no plain frame.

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

/** Whether an element can be in a frame: all but markers, pins and comments (frames too). */
export const framable = (e: { type: string }) => !isMarker(e);

/** Whether an element is content: it can be in a frame and is no frame. */
export const isContent = (e: { type: string }) => framable(e) && !isFrame(e);

/**
 * The frames as a tree. `parent`: the frame each element is in, by id (none: absent). `children`:
 * the members of each frame, in z-order. `depth`: how many ancestors each element has. A `frameId`
 * that names no frame reads as none, and so does the `frameId` of every frame in a cycle (A in B,
 * B in A: both are top-level).
 */
export type FrameTree = {
   parent: ReadonlyMap<string, string>;
   children: ReadonlyMap<string, readonly string[]>;
   depth: ReadonlyMap<string, number>;
};

const trees = new WeakMap<readonly CanvasElement[], FrameTree>();

/** The frame tree of `doc`, made once per elements array. */
export function frameTree(doc: CanvasDoc): FrameTree {
   const known = trees.get(doc.elements);
   if (known) return known;
   const frames = new Map(doc.elements.flatMap((e) => (isFrame(e) ? [[e.id, e] as const] : [])));
   const raw = (e: CanvasElement) => {
      const f = frameIdOf(e);
      return f && framable(e) && frames.has(f) ? f : undefined;
   };
   // Frames in a cycle: follow each frame's chain; a chain that comes back to itself is a cycle.
   const cycle = new Set<string>();
   const done = new Set<string>();
   for (const f of frames.values()) {
      const path: string[] = [];
      let cur: string | undefined = f.id;
      while (cur && !done.has(cur) && !path.includes(cur)) {
         path.push(cur);
         cur = raw(frames.get(cur)!);
      }
      if (cur && path.includes(cur)) for (const id of path.slice(path.indexOf(cur))) cycle.add(id);
      for (const id of path) done.add(id);
   }
   const parent = new Map<string, string>();
   const children = new Map<string, string[]>();
   for (const e of doc.elements) {
      const p = raw(e);
      if (!p || (isFrame(e) && cycle.has(e.id))) continue;
      parent.set(e.id, p);
      const list = children.get(p);
      if (list) list.push(e.id);
      else children.set(p, [e.id]);
   }
   const depth = new Map<string, number>();
   const depthOf = (id: string): number => {
      let d = depth.get(id);
      if (d === undefined) {
         const p = parent.get(id);
         d = p ? depthOf(p) + 1 : 0;
         depth.set(id, d);
      }
      return d;
   };
   for (const e of doc.elements) depthOf(e.id);
   const tree = { parent, children, depth };
   trees.set(doc.elements, tree);
   return tree;
}

/** The frame element `e` is in, or null (no `frameId`, it names no frame, or a cycle). */
export function frameOf(doc: CanvasDoc, e: { id: string }): FrameElement | null {
   const id = frameTree(doc).parent.get(e.id);
   const f = id ? doc.elements.find((x) => x.id === id) : undefined;
   return f && isFrame(f) ? f : null;
}

/** The ids of the frames element `id` is in: its parent first, then the parent's parent, and so on. */
export function ancestors(doc: CanvasDoc, id: string): string[] {
   const { parent } = frameTree(doc);
   const out: string[] = [];
   for (let p = parent.get(id); p; p = parent.get(p)) out.push(p);
   return out;
}

/** The ids of the descendants of frame `id`: its members, their members, and so on, in z-order. */
export function descendants(doc: CanvasDoc, id: string): string[] {
   const { children } = frameTree(doc);
   const below = new Set<string>();
   const todo = [id];
   while (todo.length)
      for (const c of children.get(todo.pop()!) ?? []) {
         below.add(c);
         todo.push(c);
      }
   return below.size ? doc.elements.flatMap((e) => (below.has(e.id) ? [e.id] : [])) : [];
}

/** Whether element `id` is in frame `frameId`, at any depth. */
export const isInside = (doc: CanvasDoc, id: string, frameId: string): boolean =>
   ancestors(doc, id).includes(frameId);

/** The elements in frame `id` (its direct members, frames too), in z-order. */
export function frameMembers(doc: CanvasDoc, id: string): CanvasElement[] {
   const ids = new Set(frameTree(doc).children.get(id));
   return ids.size ? doc.elements.filter((e) => ids.has(e.id)) : [];
}

/** The descendants of frame `id` (see `descendants`) as elements, in z-order. */
export function descendantEls(doc: CanvasDoc, id: string): CanvasElement[] {
   const below = new Set(descendants(doc, id));
   return below.size ? doc.elements.filter((e) => below.has(e.id)) : [];
}

/** The nearest collapsed frame `id` is in (not `open`), or null. */
function collapsedAbove(
   doc: CanvasDoc,
   byId: ReadonlyMap<string, CanvasElement>,
   id: string,
   open: string | null,
): string | null {
   for (const a of ancestors(doc, id)) {
      const f = byId.get(a);
      if (f && isFrame(f) && f.collapsed && a !== open) return a;
   }
   return null;
}

/**
 * The elements the board does not show, by id, with the collapsed frame each is folded into: the
 * descendants of collapsed frames (inner frames too), except those of frame `open` (shown over the
 * board).
 */
export function foldedMembers(doc: CanvasDoc, open: string | null = null): Map<string, string> {
   const out = new Map<string, string>();
   if (!doc.elements.some((e) => isFrame(e) && e.collapsed && e.id !== open)) return out;
   const byId = new Map(doc.elements.map((e) => [e.id, e]));
   for (const e of doc.elements) {
      const f = framable(e) ? collapsedAbove(doc, byId, e.id, open) : null;
      if (f && staysIn(doc, byId, e, f)) out.set(e.id, f);
   }
   return out;
}

/**
 * Whether element `e` under collapsed frame `f` folds into it with the rest: all but an arrow with
 * an end bound to an element outside `f`. Such an arrow is still drawn, to the card.
 */
function staysIn(
   doc: CanvasDoc,
   byId: ReadonlyMap<string, CanvasElement>,
   e: CanvasElement,
   f: string,
): boolean {
   if (e.type !== "arrow") return true;
   return [e.from, e.to].every((end) => {
      if (!("element" in end) || end.element === f) return true;
      return !byId.has(end.element) || isInside(doc, end.element, f);
   });
}

/** The collapsed frame `e` is folded into (see `foldedMembers`), or null. */
export function foldedInto(
   doc: CanvasDoc,
   e: CanvasElement,
   open: string | null = null,
): FrameElement | null {
   if (!framable(e) || !frameTree(doc).parent.has(e.id)) return null;
   const byId = new Map(doc.elements.map((x) => [x.id, x]));
   const f = collapsedAbove(doc, byId, e.id, open);
   return f && staysIn(doc, byId, e, f) ? (byId.get(f) as FrameElement) : null;
}

/**
 * Whether frame `id` can turn into a subcanvas: it is an open frame, and no frame above or below
 * it is collapsed (a subcanvas holds no subcanvas).
 */
export function canCollapse(doc: CanvasDoc, id: string): boolean {
   const byId = new Map(doc.elements.map((e) => [e.id, e]));
   const f = byId.get(id);
   if (!f || !isFrame(f) || f.collapsed) return false;
   const shut = (x: string) => {
      const e = byId.get(x);
      return !!e && isFrame(e) && !!e.collapsed;
   };
   return !ancestors(doc, id).some(shut) && !descendants(doc, id).some(shut);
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
 * The ops that turn subcanvas `id` back into a frame: the frame keeps its place, its descendants
 * move (inner frames with their members) so their box starts `SUBCANVAS_PAD` inside its top-left corner, and it takes their size plus the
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
   const boxes = [subcanvasBounds(doc, id), ...pins.flatMap((p) => pinSpotBox(doc, p))];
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

/** A marker's point (as an empty box) or area (`freeAnchor`); none for one on an element. */
function pinSpotBox(doc: CanvasDoc, e: CanvasElement): Box[] {
   const a = isMarker(e) ? freeAnchor(doc, e) : null;
   if (!a) return [];
   return ["area" in a ? a.area : { x: a.x, y: a.y, w: 0, h: 0 }];
}

/**
 * Markers (side chat pins, comments) on a point, an area or a gone element that are in frame `id`:
 * they have its `frameId`.
 */
const subcanvasPins = (doc: CanvasDoc, id: string) =>
   doc.elements.filter((e) => isMarker(e) && frameIdOf(e) === id);

/**
 * The ops that turn frame `id` into a subcanvas: `collapsed`, and the side chat pins on a point or an
 * area inside the frame join it (`frameId`), so they show on its card and inside it. Empty when `id`
 * cannot turn into a subcanvas (`canCollapse`).
 */
export function collapseOps(doc: CanvasDoc, id: string): Op[] {
   const f = doc.elements.find((e) => e.id === id);
   if (!f || !isFrame(f) || !canCollapse(doc, id)) return [];
   const ops: Op[] = [{ op: "update", id, patch: { collapsed: true } }];
   for (const e of doc.elements) {
      const a = isMarker(e) && !frameIdOf(e) ? freeAnchor(doc, e) : null;
      if (!a) continue;
      const spot = "area" in a ? center(a.area) : a;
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

/**
 * The deepest open frame at canvas point `p` (or that holds all of box `p`), the topmost of those as
 * deep, or null. Never `except`
 * or a frame in it, and never a frame folded into a subcanvas (it is not on the board). With `open`
 * (the open subcanvas): only the frames in it, which are then shown.
 */
export function frameAt(
   doc: CanvasDoc,
   p: Pt | Box,
   except?: string,
   open: string | null = null,
): FrameElement | null {
   const holds = (b: Box) => ("w" in p ? within(b, p) : contains(b, p));
   const { depth } = frameTree(doc);
   const folded = foldedMembers(doc, open);
   let best: FrameElement | null = null;
   for (let i = doc.elements.length - 1; i >= 0; i--) {
      const e = doc.elements[i]!;
      if (!isFrame(e) || e.collapsed || folded.has(e.id) || !holds(boxOf(e))) continue;
      if (open && !isInside(doc, e.id, open)) continue;
      if (except && (e.id === except || isInside(doc, e.id, except))) continue;
      if (!best || depth.get(e.id)! > depth.get(best.id)!) best = e;
   }
   return best;
}

/**
 * The frame element `e` belongs in by its place: the deepest open frame its center is in. A frame
 * goes only in a frame that holds all of it, so a frame drawn around another never goes inside it.
 * With `open` (the open subcanvas): the deepest frame in it, else `open` itself.
 */
export const frameByPlace = (
   doc: CanvasDoc,
   e: CanvasElement,
   open: string | null = null,
): string | null =>
   framable(e)
      ? (frameAt(doc, isFrame(e) ? boxOf(e) : center(boxOf(e)), e.id, open)?.id ?? open)
      : null;

/** The op that puts `e` in frame `to` (null: in none), or null when it is there already. */
function setFrameOp(e: CanvasElement, to: string | null): Op | null {
   const cur = frameIdOf(e) ?? null;
   if (cur === to) return null;
   return to
      ? { op: "update", id: e.id, patch: { frameId: to } }
      : { op: "update", id: e.id, patch: {}, unset: ["frameId"] };
}

/**
 * The ops that put the elements `ids` in the frame their place says (after a move). Elements under
 * a collapsed frame stay (they are not on the board), and so do pins. With `open` (the open
 * subcanvas): its elements move between the frames in it, and never leave it.
 */
export function refitOps(doc: CanvasDoc, ids: readonly string[], open: string | null = null): Op[] {
   const want = new Set(ids);
   const byId = new Map(doc.elements.map((e) => [e.id, e]));
   const ops: Op[] = [];
   for (const e of doc.elements) {
      if (!want.has(e.id) || !framable(e)) continue;
      const sub = collapsedAbove(doc, byId, e.id, null);
      if (sub && sub !== open) continue;
      const op = setFrameOp(e, frameByPlace(doc, e, sub));
      if (op) ops.push(op);
   }
   return ops;
}

/**
 * The ops after frame `id` was made, moved onto nothing new, or resized: elements and frames wholly
 * inside it that have the same parent as it (or none, like it) join it; members whose center is now
 * outside it leave, to its parent.
 */
export function captureOps(doc: CanvasDoc, id: string): Op[] {
   const f = doc.elements.find((e) => e.id === id);
   if (!f || !isFrame(f) || f.collapsed) return [];
   const { parent } = frameTree(doc);
   const up = parent.get(id) ?? null;
   const above = new Set(ancestors(doc, id));
   const box = boxOf(f);
   const ops: Op[] = [];
   for (const e of doc.elements) {
      if (!framable(e) || e.id === id || above.has(e.id)) continue;
      const cur = parent.get(e.id) ?? null;
      const b = boxOf(e);
      if (cur === id) {
         if (!contains(box, center(b))) ops.push(setFrameOp(e, up)!);
      } else if (cur === up && within(box, b)) ops.push(setFrameOp(e, id)!);
   }
   return ops;
}

/**
 * Create ops with `frameId` filled in by place for new elements that have none (a shape drawn, a
 * file dropped or elements pasted into a frame). Elements that name a frame keep it. With `open`
 * (the open subcanvas): new elements go in it (in the deepest frame in it by place); a `frameId`
 * that names a frame outside it is replaced. A new frame that other ops put elements in (a wrap)
 * is not placed by place (it could land in one of them): it stays where `open` says.
 */
export function placeCreates(doc: CanvasDoc, ops: readonly Op[], open: string | null = null): Op[] {
   if (!open && !doc.elements.some(isFrame)) return [...ops];
   const made = new Set(ops.flatMap((op) => (op.op === "create" ? [op.element.id] : [])));
   const hosts = new Set(ops.flatMap((op) => (op.op === "update" ? [op.patch.frameId] : [])));
   const keep = (f: string | undefined) =>
      !!f && (!open || f === open || made.has(f) || isInside(doc, f, open));
   return ops.map((op) => {
      if (op.op !== "create" || keep(frameIdOf(op.element))) return op;
      const f = hosts.has(op.element.id) ? open : frameByPlace(doc, op.element, open);
      if (f) return { ...op, element: { ...op.element, frameId: f } };
      if (!frameIdOf(op.element)) return op;
      const { frameId: _, ...rest } = op.element as CanvasElement & { frameId?: string };
      return { ...op, element: rest as CanvasElement };
   });
}

/** `ids` plus the descendants of the frames among them, in order, without duplicates. */
export function withMembers(doc: CanvasDoc, ids: readonly string[]): string[] {
   const { children } = frameTree(doc);
   const out = new Set(ids);
   for (const id of ids) if (children.has(id)) for (const d of descendants(doc, id)) out.add(d);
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
 * The ops that wrap the elements `ids` (pins left out) in a new frame around them, with `FRAME_PAD`
 * around, and put them in it. An element in a frame that is wrapped too comes along with it. The new
 * frame is in the parent the wrapped elements share, else in none. Null when nothing can be wrapped.
 */
export function wrapOps(
   doc: CanvasDoc,
   ids: readonly string[],
   name?: string,
): { ops: Op[]; frame: FrameElement } | null {
   const want = new Set(ids);
   const els = doc.elements.filter(
      (e) => want.has(e.id) && framable(e) && !ancestors(doc, e.id).some((a) => want.has(a)),
   );
   if (!els.length) return null;
   const { parent } = frameTree(doc);
   const ups = new Set(els.map((e) => parent.get(e.id)));
   const up = ups.size === 1 ? [...ups][0] : undefined;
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
   if (up) frame.frameId = up;
   const ops: Op[] = [{ op: "create", element: frame }];
   for (const e of els) {
      const op = setFrameOp(e, frame.id);
      if (op) ops.push(op);
   }
   return { ops, frame };
}

/**
 * The box element `id` is clipped to: the part all its open ancestors share, up to the first
 * collapsed one (a subcanvas does not clip what is in it). Null when it is in no open frame.
 * `frames`: the frames by id, when the caller has them.
 */
export function clipBox(
   doc: CanvasDoc,
   id: string,
   frames?: ReadonlyMap<string, CanvasElement>,
): Box | null {
   let x0 = -Infinity;
   let y0 = -Infinity;
   let x1 = Infinity;
   let y1 = Infinity;
   let any = false;
   for (const a of ancestors(doc, id)) {
      const f = frames ? frames.get(a) : doc.elements.find((e) => e.id === a);
      if (!f || !isFrame(f) || f.collapsed) break;
      any = true;
      x0 = Math.max(x0, f.x);
      y0 = Math.max(y0, f.y);
      x1 = Math.min(x1, f.x + f.w);
      y1 = Math.min(y1, f.y + f.h);
   }
   return any ? { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) } : null;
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
