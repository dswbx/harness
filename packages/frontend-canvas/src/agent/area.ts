import { arrowBounds, arrowGeo, type Box, type Fold, liveBox, type Sizes } from "../doc/geometry";
import { STROKE, styleOf } from "../doc/look";
import { pinBox } from "../doc/pin";
import { type CanvasDoc, type CanvasElement, isArrow } from "../doc/schema";
import type { Area } from "../tools";

/**
 * An element's bounds in canvas px: an arrow's from its line (the document's may be stale or 0), a
 * pin's where it is now (it follows its element), a collapsed frame's its card. With `fold`, arrows
 * end at the cards of collapsed frames, as drawn.
 */
export function boundsOf(doc: CanvasDoc, el: CanvasElement, sizes?: Sizes, fold?: Fold): Box {
   if (isArrow(el))
      return arrowBounds(arrowGeo(doc, el, STROKE[styleOf(el).strokeWidth], sizes, fold));
   if (el.type === "pin") return pinBox(doc, el, sizes);
   return liveBox(el, sizes);
}

/** Whether two boxes overlap or touch. */
export const touches = (a: Box, b: Box) =>
   a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;

/** The box around boxes; null for none. */
export function union(boxes: Box[]): Box | null {
   if (!boxes.length) return null;
   const x = Math.min(...boxes.map((b) => b.x));
   const y = Math.min(...boxes.map((b) => b.y));
   const r = Math.max(...boxes.map((b) => b.x + b.w));
   const btm = Math.max(...boxes.map((b) => b.y + b.h));
   return { x, y, w: r - x, h: btm - y };
}

/** Room around elements `canvas_view` shows by id or whole. */
export const VIEW_MARGIN = 40;
/** The longest side of a `canvas_view` image, in px (larger images are scaled down by the Agent anyway). */
export const VIEW_MAX_EDGE = 1568;

const grow = (b: Box, m: number): Box => ({
   x: b.x - m,
   y: b.y - m,
   w: b.w + 2 * m,
   h: b.h + 2 * m,
});

/**
 * The part of the board `canvas_view` shows: `area` as given, the elements `ids` with a margin, or the
 * whole board. Throws when there is nothing to show.
 */
export function viewArea(doc: CanvasDoc, input: { ids?: string[]; area?: Area }): Area {
   if (input.area) return input.area;
   let els = doc.elements;
   if (input.ids) {
      const want = new Set(input.ids);
      els = els.filter((e) => want.has(e.id));
      const missing = input.ids.filter((id) => !els.some((e) => e.id === id));
      if (missing.length) throw new Error(`No element ${missing.join(", ")} on the board.`);
   }
   const box = union(els.map((e) => boundsOf(doc, e)));
   if (!box) throw new Error("The board is empty.");
   return grow({ ...box, w: Math.max(box.w, 1), h: Math.max(box.h, 1) }, VIEW_MARGIN);
}

/** CSS px per canvas px for drawing `area`: 1, or less so its longest side fits `VIEW_MAX_EDGE`. */
export const viewZoom = (area: Area) => Math.min(1, VIEW_MAX_EDGE / Math.max(area.w, area.h));
