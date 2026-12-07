import { foldedMembers, isFrame, subcanvasDoc } from "../doc/frames";
import { type Box, elementBounds as boundsOf, type Fold } from "../doc/geometry";
import type { CanvasDoc, FrameElement } from "../doc/schema";
import type { Area } from "../tools";

export { boundsOf };

/** As the board shows it: members of subcanvases folded into their cards (arrows end there). */
export const BOARD_FOLD: Fold = { open: null };

/**
 * Why `id` cannot be the `in` of a canvas tool (it must name a subcanvas: a collapsed frame); null
 * when it can.
 */
export function subcanvasError(doc: CanvasDoc, id: string): string | null {
   const f = doc.elements.find((e) => e.id === id);
   const want = "`in` takes the id of a subcanvas (a collapsed frame)";
   if (!f) return `no element ${id}: ${want}`;
   if (!isFrame(f)) return `element ${id} is a ${f.type}, not a subcanvas: ${want}`;
   if (!f.collapsed)
      return `frame ${id} is not collapsed, so it is no subcanvas: its members are on the board, leave out \`in\``;
   return null;
}

/** Subcanvas `id` and its members in local coordinates (`subcanvasDoc`); throws when it is none. */
export function subcanvasOf(doc: CanvasDoc, id: string): { frame: FrameElement; doc: CanvasDoc } {
   const error = subcanvasError(doc, id);
   if (error) throw new Error(`${error[0]!.toUpperCase()}${error.slice(1)}.`);
   const frame = doc.elements.find((e) => e.id === id) as FrameElement;
   return { frame, doc: subcanvasDoc(doc, id) };
}

/** The hint for ids of elements folded into a subcanvas: read them with `in`. */
export const inSubcanvasHint = (id: string, f: string) =>
   `${id} is in subcanvas ${f} (a collapsed frame), not on the board: use "in": "${f}"`;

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
export function viewArea(
   doc: CanvasDoc,
   input: { ids?: string[]; area?: Area },
   /** The subcanvas `doc` is the document of (`subcanvasDoc`), for the errors. */
   sub?: string,
): Area {
   if (input.area) return input.area;
   // Members of subcanvases are not on the board: their cards are.
   const folded = foldedMembers(doc);
   let els = doc.elements.filter((e) => !folded.has(e.id));
   if (input.ids) {
      const want = new Set(input.ids);
      els = els.filter((e) => want.has(e.id));
      const missing = input.ids.filter((id) => !els.some((e) => e.id === id));
      const hidden = missing.find((id) => folded.has(id));
      if (hidden) throw new Error(`${inSubcanvasHint(hidden, folded.get(hidden)!)}.`);
      if (missing.length)
         throw new Error(
            `No element ${missing.join(", ")} ${sub ? `in subcanvas ${sub}` : "on the board"}.`,
         );
   }
   const box = union(els.map((e) => boundsOf(doc, e, undefined, BOARD_FOLD)));
   if (!box) throw new Error(sub ? `Subcanvas ${sub} is empty.` : "The board is empty.");
   return grow({ ...box, w: Math.max(box.w, 1), h: Math.max(box.h, 1) }, VIEW_MARGIN);
}

/** CSS px per canvas px for drawing `area`: 1, or less so its longest side fits `VIEW_MAX_EDGE`. */
export const viewZoom = (area: Area) => Math.min(1, VIEW_MAX_EDGE / Math.max(area.w, area.h));
