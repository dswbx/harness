import { foldedInto } from "./frames";
import { type Box, bindable, liveBox, type Pt, type Sizes } from "./geometry";
import { newId } from "./make";
import type { CanvasDoc, CanvasElement, PinAnchor } from "./schema";

// A pin is a side chat's place on the board. Its tip (bottom left corner) is at its spot: the top
// right corner of the element or area it is pinned to, or its point. A pin on an element follows it.

export type PinElement = Extract<CanvasElement, { type: "pin" }>;

/** A pin's size in canvas px (the body above and right of the tip). */
export const PIN_SIZE = 24;

export const isPin = (e: CanvasElement): e is PinElement => e.type === "pin";

/**
 * The box of what a pin is pinned to: the element's box (a member of a collapsed frame: the frame's
 * card), the area, or the point (0 size). Null for an element that is not on the board.
 */
export function anchorBox(doc: CanvasDoc, anchor: PinAnchor, sizes?: Sizes): Box | null {
   if ("element" in anchor) {
      const el = doc.elements.find((e) => e.id === anchor.element);
      if (!el || !bindable(el)) return null;
      return liveBox(foldedInto(doc, el) ?? el, sizes);
   }
   if ("area" in anchor) return anchor.area;
   return { x: anchor.x, y: anchor.y, w: 0, h: 0 };
}

/** Where the tip of a pin on `anchor` is. */
export function anchorSpot(doc: CanvasDoc, anchor: PinAnchor, sizes?: Sizes): Pt | null {
   const b = anchorBox(doc, anchor, sizes);
   return b && { x: b.x + b.w, y: b.y };
}

/** Where a pin's tip is now; its own last place when its element is gone. */
export function pinSpot(doc: CanvasDoc, pin: PinElement, sizes?: Sizes): Pt {
   return anchorSpot(doc, pin.anchor, sizes) ?? { x: pin.x, y: pin.y + pin.h };
}

/** A pin's body box in canvas px, where it is now. */
export function pinBox(doc: CanvasDoc, pin: PinElement, sizes?: Sizes): Box {
   const p = pinSpot(doc, pin, sizes);
   return { x: p.x, y: p.y - PIN_SIZE, w: PIN_SIZE, h: PIN_SIZE };
}

/** A new pin for the side chat `threadId`, placed at its anchor's spot. */
export function makePin(
   doc: CanvasDoc,
   anchor: PinAnchor,
   threadId: string,
   title: string,
   sizes?: Sizes,
): PinElement {
   const p = anchorSpot(doc, anchor, sizes) ?? { x: 0, y: 0 };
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
   };
}
