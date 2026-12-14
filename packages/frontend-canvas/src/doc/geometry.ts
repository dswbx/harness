import { foldedInto, isFrame, isInside } from "./frames";
import { STROKE, styleOf } from "./look";
import { isMarker, pinBox } from "./pin";
import {
   type ArrowElement,
   type ArrowEnd,
   boxOf,
   type CanvasDoc,
   type CanvasElement,
   drawnSize,
   isArrow,
   isBound,
} from "./schema";

// Arrow geometry, from the document, not from React Flow's handles: ends clip to the outline of the
// element they are bound to (rectangle or ellipse) with a small gap; a curve is a quadratic bezier
// through a point `bend` px off the middle of the straight line.

export type Pt = { x: number; y: number };
export type Box = { x: number; y: number; w: number; h: number };
/** Sizes the View measured, by element id: newer than the document's `measured`. */
export type Sizes = ReadonlyMap<string, { w: number; h: number }>;
type EndInfo = { kind: "point"; p: Pt } | { kind: "box"; box: Box; ellipse: boolean };
/**
 * How the board shows collapsed frames: an element folded into one (see `foldedInto`) is drawn as
 * its card, so arrows end there and hit tests skip it. `open`: the frame shown over the board, whose
 * members are drawn as they are. Undefined: the document's own boxes (no folding).
 */
export type Fold = { open: string | null };

const sub = (a: Pt, b: Pt) => ({ x: a.x - b.x, y: a.y - b.y });
const len = (a: Pt) => Math.hypot(a.x, a.y);
const mid = (a: Pt, b: Pt) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const center = (b: Box) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/** Elements an arrow can bind to: all but arrows and markers (pins, comments). */
export const bindable = (e: CanvasElement) => e.type !== "arrow" && !isMarker(e);

/**
 * The element's box. A text sizes itself: the size the View measured, when there is one. Any other
 * element is drawn at its `drawnSize` (React Flow is told that size, so it reports no change that
 * comes from the document): `w`×`h`, a task card's held to `TASK_CARD_LIMITS`.
 */
export function liveBox(e: CanvasElement, sizes?: Sizes): Box {
   if (e.type === "frame") return boxOf(e);
   if (e.type !== "text") return { x: e.x, y: e.y, ...drawnSize(e) };
   const b = boxOf(e);
   const m = sizes?.get(e.id);
   return m ? { x: b.x, y: b.y, w: m.w, h: m.h } : b;
}

function inside(p: Pt, b: Box, ellipse: boolean, pad = 0) {
   if (ellipse) {
      const c = center(b);
      const rx = b.w / 2 + pad;
      const ry = b.h / 2 + pad;
      return ((p.x - c.x) / rx) ** 2 + ((p.y - c.y) / ry) ** 2 <= 1;
   }
   return p.x >= b.x - pad && p.x <= b.x + b.w + pad && p.y >= b.y - pad && p.y <= b.y + b.h + pad;
}

/** The top-most element an arrow can bind to at a canvas point. */
export function hitTest(
   doc: CanvasDoc,
   p: Pt,
   exclude?: Set<string>,
   sizes?: Sizes,
   fold?: Fold,
): string | null {
   // Frames are drawn behind everything: they are hit only where no other element is.
   for (const frames of [false, true]) {
      for (let i = doc.elements.length - 1; i >= 0; i--) {
         const e = doc.elements[i]!;
         if (isFrame(e) !== frames || !bindable(e) || exclude?.has(e.id)) continue;
         // In the frame overlay only what is in the open frame is there.
         if (fold?.open && !isInside(doc, e.id, fold.open)) continue;
         if (fold && foldedInto(doc, e, fold.open)) continue;
         if (inside(p, liveBox(e, sizes), e.type === "ellipse", 4)) return e.id;
      }
   }
   return null;
}

export function resolveEnd(doc: CanvasDoc, end: ArrowEnd, sizes?: Sizes, fold?: Fold): EndInfo {
   if (!isBound(end)) return { kind: "point", p: end };
   const e = doc.elements.find((x) => x.id === end.element);
   if (!e || !bindable(e)) return { kind: "point", p: { x: 0, y: 0 } };
   const card = fold && foldedInto(doc, e, fold.open);
   if (card) return { kind: "box", box: liveBox(card), ellipse: false };
   return { kind: "box", box: liveBox(e, sizes), ellipse: e.type === "ellipse" };
}

/** Where the line from the box center toward `toward` leaves the box, plus `gap`. */
function clip(info: EndInfo, toward: Pt, gap: number): Pt {
   if (info.kind === "point") return info.p;
   const c = center(info.box);
   const d = sub(toward, c);
   if (inside(toward, info.box, info.ellipse)) return c;
   const rx = info.box.w / 2 + gap;
   const ry = info.box.h / 2 + gap;
   const t = info.ellipse
      ? 1 / Math.sqrt((d.x / rx) ** 2 + (d.y / ry) ** 2)
      : Math.min(d.x ? rx / Math.abs(d.x) : Infinity, d.y ? ry / Math.abs(d.y) : Infinity);
   return { x: c.x + d.x * t, y: c.y + d.y * t };
}

export type ArrowGeo = {
   /** Start and end points (after clipping). */
   a: Pt;
   b: Pt;
   /** Bezier control point. */
   ctrl: Pt;
   /** The curve's middle: label and bend handle. */
   mid: Pt;
   /** SVG path of the line and of the heads ("" for none). */
   path: string;
   heads: string;
};

/** The gap between an arrow end and the outline it is bound to. */
const GAP = 6;

export function arrowGeometry(
   fromInfo: EndInfo,
   toInfo: EndInfo,
   arrow: Pick<ArrowElement, "bend" | "heads">,
   strokeW: number,
): ArrowGeo {
   const ca = fromInfo.kind === "point" ? fromInfo.p : center(fromInfo.box);
   const cb = toInfo.kind === "point" ? toInfo.p : center(toInfo.box);
   const perpOf = (p: Pt, q: Pt) => {
      const d = sub(q, p);
      const l = len(d) || 1;
      return { x: -d.y / l, y: d.x / l };
   };
   // Aim at the bent middle of the center line, so a curve leaves the shape in the right place.
   const p0 = perpOf(ca, cb);
   const m0 = mid(ca, cb);
   const aim = { x: m0.x + p0.x * arrow.bend, y: m0.y + p0.y * arrow.bend };
   const a = clip(fromInfo, arrow.bend ? aim : cb, GAP);
   const b = clip(toInfo, arrow.bend ? aim : ca, GAP);
   const perp = perpOf(a, b);
   const m = mid(a, b);
   const midPt = { x: m.x + perp.x * arrow.bend, y: m.y + perp.y * arrow.bend };
   // A quadratic bezier passes through midPt at t = 0.5 when ctrl = 2 * midPt - m.
   const ctrl = { x: 2 * midPt.x - m.x, y: 2 * midPt.y - m.y };
   const path = arrow.bend
      ? `M ${a.x} ${a.y} Q ${ctrl.x} ${ctrl.y} ${b.x} ${b.y}`
      : `M ${a.x} ${a.y} L ${b.x} ${b.y}`;

   const head = (tip: Pt, from: Pt) => {
      const d = sub(tip, from);
      const l = len(d) || 1;
      const u = { x: d.x / l, y: d.y / l };
      const size = 10 + strokeW * 2.2;
      const back = { x: tip.x - u.x * size, y: tip.y - u.y * size };
      const w = size * 0.55;
      return `M ${back.x - u.y * w} ${back.y + u.x * w} L ${tip.x} ${tip.y} L ${back.x + u.y * w} ${back.y - u.x * w}`;
   };
   const heads: string[] = [];
   if (arrow.heads === "end" || arrow.heads === "both") heads.push(head(b, arrow.bend ? ctrl : a));
   if (arrow.heads === "start" || arrow.heads === "both")
      heads.push(head(a, arrow.bend ? ctrl : b));
   return { a, b, ctrl, mid: midPt, path, heads: heads.join(" ") };
}

/** The geometry of an arrow in a document. */
export function arrowGeo(
   doc: CanvasDoc,
   arrow: ArrowElement,
   strokeW: number,
   sizes?: Sizes,
   fold?: Fold,
) {
   return arrowGeometry(
      resolveEnd(doc, arrow.from, sizes, fold),
      resolveEnd(doc, arrow.to, sizes, fold),
      arrow,
      strokeW,
   );
}

/** The bounds of an arrow's line (rounded out to whole px). */
export function arrowBounds(geo: ArrowGeo): Box {
   const at = (t: number) => ({
      x: (1 - t) ** 2 * geo.a.x + 2 * (1 - t) * t * geo.ctrl.x + t ** 2 * geo.b.x,
      y: (1 - t) ** 2 * geo.a.y + 2 * (1 - t) * t * geo.ctrl.y + t ** 2 * geo.b.y,
   });
   const pts = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1].map(at);
   const x = Math.floor(Math.min(...pts.map((p) => p.x)));
   const y = Math.floor(Math.min(...pts.map((p) => p.y)));
   return {
      x,
      y,
      w: Math.ceil(Math.max(...pts.map((p) => p.x))) - x,
      h: Math.ceil(Math.max(...pts.map((p) => p.y))) - y,
   };
}

/**
 * An element's bounds in canvas px: an arrow's from its line (the document's may be stale or 0), a
 * pin's where it is now (it follows its element), a collapsed frame's its card. With `fold`, arrows
 * end at the cards of collapsed frames, as drawn.
 */
export function elementBounds(doc: CanvasDoc, el: CanvasElement, sizes?: Sizes, fold?: Fold): Box {
   if (isArrow(el))
      return arrowBounds(arrowGeo(doc, el, STROKE[styleOf(el).strokeWidth], sizes, fold));
   if (isMarker(el)) return pinBox(doc, el, sizes);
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

/** The bend for a dragged middle handle at `p`: 0 (straight) near the straight line. */
export function bendFromPoint(a: Pt, b: Pt, p: Pt): number {
   const d = sub(b, a);
   const l = len(d) || 1;
   const perp = { x: -d.y / l, y: d.x / l };
   const m = mid(a, b);
   const bend = (p.x - m.x) * perp.x + (p.y - m.y) * perp.y;
   return Math.abs(bend) < 6 ? 0 : Math.round(bend);
}

// Shift constraints (plan: canvas-design-tools, section 5). Pure, so every gesture shares them.

/** The angle step Shift snaps lines and arrows to. */
export const SNAP_DEG = 15;
/** Drops float noise (`cos 90°` is 6e-17) so snapped points land on clean values. */
const clean = (n: number) => Math.round(n * 1e6) / 1e6;

/** `b` moved so the box `a`-`b` is a square: the longer side wins, `b` keeps its quadrant. */
export function constrainSquare(a: Pt, b: Pt): Pt {
   const dx = b.x - a.x;
   const dy = b.y - a.y;
   const s = Math.max(Math.abs(dx), Math.abs(dy));
   return { x: clean(a.x + (dx < 0 ? -s : s)), y: clean(a.y + (dy < 0 ? -s : s)) };
}

/** `b` turned around `a` to the nearest multiple of `stepDeg`, keeping its distance. */
export function snapAngle(a: Pt, b: Pt, stepDeg = SNAP_DEG): Pt {
   const dx = b.x - a.x;
   const dy = b.y - a.y;
   const r = Math.hypot(dx, dy);
   if (!r) return { x: b.x, y: b.y };
   const step = (stepDeg * Math.PI) / 180;
   const ang = Math.round(Math.atan2(dy, dx) / step) * step;
   return { x: clean(a.x + r * Math.cos(ang)), y: clean(a.y + r * Math.sin(ang)) };
}

/** `p` pinned to the axis it moved furthest along from `start` (a drag with Shift held). */
export function lockAxis(start: Pt, p: Pt): Pt {
   return Math.abs(p.x - start.x) >= Math.abs(p.y - start.y)
      ? { x: p.x, y: start.y }
      : { x: start.x, y: p.y };
}

/** Where an arrow end sits for snapping the other end: the point, or the bound element's center. */
export function endAnchor(doc: CanvasDoc, end: ArrowEnd, sizes?: Sizes, fold?: Fold): Pt {
   const info = resolveEnd(doc, end, sizes, fold);
   return info.kind === "point" ? info.p : center(info.box);
}

/** A line is an arrow without heads. Lines never bind to elements (their ends stay points). */
export const isLine = (a: Pick<ArrowElement, "heads">) => a.heads === "none";
