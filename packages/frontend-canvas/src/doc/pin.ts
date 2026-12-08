import { foldedInto, foldedMembers, isFrame } from "./frames";
import { type Box, bindable, liveBox, type Pt, type Sizes } from "./geometry";
import { newId } from "./make";
import type { CanvasDoc, CanvasElement, PinAnchor } from "./schema";

// A pin is a side chat's place on the board. Its tip (bottom left corner) is at its spot: the top
// right corner of the element or area it is pinned to, or its point. A pin on an element follows it.
// A pin is in a subcanvas (ADR 0043) when its element is a member of one; a pin on a point or an area
// there has `frameId` (pins are in no plain frame). In a closed subcanvas the board shows it on the
// card; in the open one, at its place inside.

export type PinElement = Extract<CanvasElement, { type: "pin" }>;

/** A pin's size in canvas px (the body above and right of the tip). */
export const PIN_SIZE = 24;

export const isPin = (e: CanvasElement): e is PinElement => e.type === "pin";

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
 * into; for a point or an area, `frameId` when it names a subcanvas.
 */
export function anchorSpace(
   doc: CanvasDoc,
   anchor: PinAnchor,
   frameId: string | null | undefined,
   folded = foldedMembers(doc),
): string | null {
   if ("element" in anchor) return folded.get(anchor.element) ?? null;
   const f = frameId ? doc.elements.find((e) => e.id === frameId) : undefined;
   return f && isFrame(f) && f.collapsed ? f.id : null;
}

/** The subcanvas pin `pin` is in (`anchorSpace`), or null (the board). */
export const pinSpace = (doc: CanvasDoc, pin: PinElement, folded = foldedMembers(doc)) =>
   anchorSpace(doc, pin.anchor, pin.frameId, folded);

/**
 * Where a pin's tip is now; its own last place when its element is gone. A pin in a subcanvas
 * other than `open` is on its card.
 */
export function pinSpot(
   doc: CanvasDoc,
   pin: PinElement,
   sizes?: Sizes,
   open: string | null = null,
): Pt {
   if (!("element" in pin.anchor)) {
      const space = pinSpace(doc, pin);
      const card = space && space !== open ? doc.elements.find((e) => e.id === space) : undefined;
      if (card) return topRight(liveBox(card, sizes));
   }
   return anchorSpot(doc, pin.anchor, sizes, open) ?? { x: pin.x, y: pin.y + pin.h };
}

/** A pin's body box in canvas px, where it is now. */
export function pinBox(doc: CanvasDoc, pin: PinElement, sizes?: Sizes): Box {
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
