import { clipBox, descendants, foldedMembers, isFrame } from "../../doc/frames";
import { type Box, elementBounds, type Sizes, union } from "../../doc/geometry";
import { isMarker } from "../../doc/pin";
import { type CanvasDoc, type CanvasElement, isArrow, isBound } from "../../doc/schema";

// What an image export of the board takes (pure, no DOM): the elements, their box, the output
// size, and whether the result can be a real vector SVG.

/**
 * The elements an export of `selection` takes, in z-order: the selected elements, the members of
 * selected open frames, and arrows whose bound ends all meet taken elements. Nothing selected: the
 * whole board. Pins, comments and members folded into a collapsed frame are never taken.
 */
export function exportElements(doc: CanvasDoc, selection: readonly string[]): CanvasElement[] {
   const folded = foldedMembers(doc);
   const shown = (e: CanvasElement) => !isMarker(e) && !folded.has(e.id);
   const byId = new Map(doc.elements.map((e) => [e.id, e]));
   const picked = new Set(selection.filter((id) => byId.has(id) && shown(byId.get(id)!)));
   if (!picked.size) return doc.elements.filter(shown);
   for (const id of [...picked]) {
      const el = byId.get(id)!;
      if (isFrame(el) && !el.collapsed) for (const d of descendants(doc, id)) picked.add(d);
   }
   // An end bound to a folded member meets the card it is folded into.
   const nodeOf = (id: string) => folded.get(id) ?? id;
   return doc.elements.filter((e) => {
      if (!shown(e)) return false;
      if (picked.has(e.id)) return true;
      if (!isArrow(e)) return false;
      const ends = [e.from, e.to].filter(isBound);
      return ends.length > 0 && ends.every((end) => picked.has(nodeOf(end.element)));
   });
}

/** The box of `els` in canvas px (members of open frames cut to their frame), whole pixels; null for none. */
export function exportBounds(
   doc: CanvasDoc,
   els: readonly CanvasElement[],
   sizes?: Sizes,
): Box | null {
   const boxes = els.map((e) => {
      const b = elementBounds(doc, e, sizes, { open: null });
      const c = isArrow(e) ? null : clipBox(doc, e.id);
      return c ? intersect(b, c) : b;
   });
   // A member wholly outside its frame is cut to nothing: it must not stretch the box.
   return wholePx(union(boxes.filter((b) => b.w > 0 && b.h > 0)));
}

/** The part two boxes share (0 wide or high when none). */
export const intersect = (a: Box, b: Box): Box => {
   const x = Math.max(a.x, b.x);
   const y = Math.max(a.y, b.y);
   return {
      x,
      y,
      w: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - x),
      h: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - y),
   };
};

/** `b` grown to whole pixels (outward). */
export function wholePx(b: Box | null): Box | null {
   if (!b) return null;
   const x = Math.floor(b.x);
   const y = Math.floor(b.y);
   return { x, y, w: Math.ceil(b.x + b.w) - x, h: Math.ceil(b.y + b.h) - y };
}

/** `b` (the union of the boxes) with `pad` px on every side. */
export const padded = (b: Box, pad: number): Box => ({
   x: b.x - pad,
   y: b.y - pad,
   w: b.w + pad * 2,
   h: b.h + pad * 2,
});

/**
 * Why the elements cannot be a real vector SVG, or null when they can: only rects, ellipses and
 * braces without a label or icon, and arrows without a label (the rest is HTML on the board).
 */
export function vectorBlocker(els: readonly CanvasElement[]): string | null {
   if (!els.length) return "Nothing to export";
   const blocked = els.filter((e) => !isVector(e));
   if (!blocked.length) return null;
   const labeled = blocked.every((e) => isPlainShape(e) || isArrow(e));
   return labeled
      ? "SVG needs shapes and arrows without labels or icons"
      : "SVG needs shapes and arrows only (no text, cards or frames)";
}

const isPlainShape = (e: CanvasElement) =>
   e.type === "rect" || e.type === "ellipse" || e.type === "brace";

function isVector(e: CanvasElement): boolean {
   if (e.type === "rect" || e.type === "ellipse") return !e.label.trim() && !e.icon;
   if (e.type === "brace") return !e.label.trim();
   if (isArrow(e)) return !e.label.trim();
   return false;
}

/** The title of the dialog for the selected elements: `Export rect`, `Export 3 elements`, `Export board` (none). */
export function exportTitle(selected: readonly CanvasElement[]): string {
   if (!selected.length) return "Export board";
   if (selected.length === 1) return `Export ${selected[0]!.type}`;
   return `Export ${selected.length} elements`;
}
