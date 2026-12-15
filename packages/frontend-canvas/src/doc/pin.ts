import { foldedInto, foldedMembers, isFrame } from "./frames";
import { type Box, bindable, liveBox, type Pt, type Sizes } from "./geometry";
import { newId } from "./make";
import type { Op } from "./ops";
import type { CanvasDoc, CanvasElement, CommentElement, PinAnchor } from "./schema";
import { elementName } from "./selection";

// A pin is a side chat's place on the board. Its tip (bottom left corner) is at its spot: the top
// right corner of the element or area it is pinned to, or its point. A pin on an element follows it.
// A pin is in a subcanvas (ADR 0043) when its element is a member of one; a pin on a point or an area
// there has `frameId` (pins are in no plain frame). In a closed subcanvas the board shows it on the
// card; in the open one, at its place inside.

export type PinElement = Extract<CanvasElement, { type: "pin" }>;

/** A pin's size in canvas px (the body above and right of the tip). */
export const PIN_SIZE = 24;

export const isPin = (e: CanvasElement): e is PinElement => e.type === "pin";

/** An element placed like a pin, a marker over the board: a pin or a comment (`doc/comment.ts`). */
export type Anchored = PinElement | CommentElement;

/** Whether `e` is a marker (a pin or a comment): no React Flow node, not grouped, framed or copied. */
export const isMarker = <T extends { type: string }>(e: T): e is T & Anchored =>
   e.type === "pin" || e.type === "comment";

/**
 * The box of what a pin is pinned to: the element's box (a member of a collapsed frame: the frame's
 * card, unless it is subcanvas `open`), the area, or the point (0 size). Null for an element that is
 * not on the board.
 */
export function anchorBox(
   doc: CanvasDoc,
   anchor: PinAnchor,
   sizes?: Sizes,
   open: string | null = null,
): Box | null {
   if ("element" in anchor) {
      const el = doc.elements.find((e) => e.id === anchor.element);
      if (!el || !bindable(el)) return null;
      return liveBox(foldedInto(doc, el, open) ?? el, sizes);
   }
   if ("area" in anchor) return anchor.area;
   return { x: anchor.x, y: anchor.y, w: 0, h: 0 };
}

const topRight = (b: Box): Pt => ({ x: b.x + b.w, y: b.y });

/** Where the tip of a pin on `anchor` is (`open`: as in `anchorBox`). */
export function anchorSpot(
   doc: CanvasDoc,
   anchor: PinAnchor,
   sizes?: Sizes,
   open: string | null = null,
): Pt | null {
   const b = anchorBox(doc, anchor, sizes, open);
   return b && topRight(b);
}

/**
 * The subcanvas a side chat on `anchor` is in, or null (the board): the one its element is folded
 * into; for a point, an area or an element that is gone (a detached comment), `frameId` when it
 * names a subcanvas.
 */
export function anchorSpace(
   doc: CanvasDoc,
   anchor: PinAnchor,
   frameId: string | null | undefined,
   folded = foldedMembers(doc),
): string | null {
   if ("element" in anchor && doc.elements.some((e) => e.id === anchor.element))
      return folded.get(anchor.element) ?? null;
   const f = frameId ? doc.elements.find((e) => e.id === frameId) : undefined;
   return f && isFrame(f) && f.collapsed ? f.id : null;
}

/** The subcanvas pin or comment `pin` is in (`anchorSpace`), or null (the board). */
export const pinSpace = (doc: CanvasDoc, pin: Anchored, folded = foldedMembers(doc)) =>
   anchorSpace(doc, pin.anchor, pin.frameId, folded);

/**
 * Where a pin's tip is now; its own last place when its element is gone. A pin in a subcanvas
 * other than `open` is on its card.
 */
export function pinSpot(
   doc: CanvasDoc,
   pin: Anchored,
   sizes?: Sizes,
   open: string | null = null,
): Pt {
   if (!onElement(doc, pin)) {
      const space = pinSpace(doc, pin);
      const card = space && space !== open ? doc.elements.find((e) => e.id === space) : undefined;
      if (card) return topRight(liveBox(card, sizes));
   }
   return anchorSpot(doc, pin.anchor, sizes, open) ?? { x: pin.x, y: pin.y + pin.h };
}

/** Whether a pin or comment is on an element that is on the board (not gone). */
const onElement = (doc: CanvasDoc, m: Anchored) =>
   "element" in m.anchor &&
   doc.elements.some((e) => "element" in m.anchor && e.id === m.anchor.element);

/**
 * Where a marker is when it is on no element: its point or area; for an element that is gone, its
 * own last spot as a point. Null when it is on an element that is there.
 */
export function freeAnchor(
   doc: CanvasDoc,
   m: Anchored,
): Exclude<PinAnchor, { element: string }> | null {
   if (!("element" in m.anchor)) return m.anchor;
   return onElement(doc, m) ? null : { x: m.x, y: m.y + m.h };
}

/** A pin's (or comment's) body box in canvas px, where it is now. */
export function pinBox(doc: CanvasDoc, pin: Anchored, sizes?: Sizes): Box {
   const p = pinSpot(doc, pin, sizes);
   return { x: p.x, y: p.y - PIN_SIZE, w: PIN_SIZE, h: PIN_SIZE };
}

/**
 * A new pin for the side chat `threadId`, placed at its anchor's spot. `space`: the subcanvas it is
 * made in (kept as `frameId` for a point or an area).
 */
export function makePin(
   doc: CanvasDoc,
   anchor: PinAnchor,
   threadId: string,
   title: string,
   sizes?: Sizes,
   space: string | null = null,
): PinElement {
   const p = anchorSpot(doc, anchor, sizes, space) ?? { x: 0, y: 0 };
   return {
      id: newId("pin"),
      type: "pin",
      x: p.x,
      y: p.y - PIN_SIZE,
      w: PIN_SIZE,
      h: PIN_SIZE,
      style: {},
      createdAt: Date.now(),
      createdBy: "user",
      threadId,
      anchor,
      title,
      ...(space && !("element" in anchor) ? { frameId: space } : {}),
   };
}

/** Where a pin or comment is, for people: "on Bike trip", "on an area", "on a point". */
export function anchorLabel(doc: CanvasDoc, anchor: PinAnchor): string {
   if ("element" in anchor) {
      const el = doc.elements.find((e) => e.id === anchor.element);
      return el ? `on ${elementName(el)}` : "on a deleted element";
   }
   return "area" in anchor ? "on an area" : "on a point";
}

/**
 * Where element `el` is on the board now (a jump to it shows this box): a member hidden in a
 * collapsed frame, its card; a pin or comment, what it is on (or itself).
 */
export function shownBox(doc: CanvasDoc, el: CanvasElement, sizes?: Sizes): Box {
   if (!isMarker(el)) return liveBox(foldedInto(doc, el) ?? el, sizes);
   return anchorBox(doc, el.anchor, sizes) ?? pinBox(doc, el, sizes);
}

/**
 * Moves a pin or comment on a point or an area by `dx`, `dy` (canvas px, or local in its subcanvas):
 * its anchor and its marker box, one `update`. None on an element (it follows the element) or for no
 * move.
 */
export function moveMarkerOps(m: Anchored, dx: number, dy: number): Op[] {
   const a = m.anchor;
   if ((!dx && !dy) || "element" in a) return [];
   const anchor: PinAnchor =
      "area" in a
         ? { area: { ...a.area, x: a.area.x + dx, y: a.area.y + dy } }
         : { x: a.x + dx, y: a.y + dy };
   return [{ op: "update", id: m.id, patch: { anchor, x: m.x + dx, y: m.y + dy } }];
}
