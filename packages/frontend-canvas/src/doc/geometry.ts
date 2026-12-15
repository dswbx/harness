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
// through a point `bend` px off the middle of the straight line. A step line (`route: "step"`) runs
// in horizontal and vertical segments with round corners, its middle segment `bend` px off halfway.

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
   /** A step line: its points (ends and corners), and the axis its ends leave along. */
   step?: { pts: Pt[]; axis: Axis };
};

type Axis = "x" | "y";
const other = (k: Axis): Axis => (k === "x" ? "y" : "x");
const at = (k: Axis, v: number, ov: number): Pt => (k === "x" ? { x: v, y: ov } : { x: ov, y: v });

/** The largest corner radius of a step line, px. */
const STEP_RADIUS = 12;

/** The gap between an arrow end and the outline it is bound to. */
const GAP = 6;

export function arrowGeometry(
   fromInfo: EndInfo,
   toInfo: EndInfo,
   arrow: Pick<ArrowElement, "bend" | "heads" | "route">,
   strokeW: number,
): ArrowGeo {
   if (arrow.route === "step") {
      const step = stepGeometry(fromInfo, toInfo, arrow, strokeW);
      if (step) return step;
   }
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

   const heads = headsPath(
      arrow.heads,
      a,
      b,
      arrow.bend ? ctrl : a,
      arrow.bend ? ctrl : b,
      strokeW,
   );
   return { a, b, ctrl, mid: midPt, path, heads };
}

/** An open head at `tip`, pointing away from `from`. */
function head(tip: Pt, from: Pt, strokeW: number) {
   const d = sub(tip, from);
   const l = len(d) || 1;
   const u = { x: d.x / l, y: d.y / l };
   const size = 10 + strokeW * 2.2;
   const back = { x: tip.x - u.x * size, y: tip.y - u.y * size };
   const w = size * 0.55;
   return `M ${back.x - u.y * w} ${back.y + u.x * w} L ${tip.x} ${tip.y} L ${back.x + u.y * w} ${back.y - u.x * w}`;
}

/** The heads' path: at `b` coming from `beforeB`, at `a` coming from `afterA`. */
function headsPath(
   heads: ArrowElement["heads"],
   a: Pt,
   b: Pt,
   beforeB: Pt,
   afterA: Pt,
   strokeW: number,
) {
   const out: string[] = [];
   if (heads === "end" || heads === "both") out.push(head(b, beforeB, strokeW));
   if (heads === "start" || heads === "both") out.push(head(a, afterA, strokeW));
   return out.join(" ");
}

/** Where an end leaves along axis `k`, toward `sign`: a box's side middle (plus the gap), or the point. */
function sideOf(info: EndInfo, k: Axis, sign: number): Pt {
   if (info.kind === "point") return info.p;
   const c = center(info.box);
   const half = (k === "x" ? info.box.w : info.box.h) / 2 + GAP;
   return at(k, c[k] + sign * half, c[other(k)]);
}

/**
 * A step line: the ends leave along the axis where the centers are further apart (left/right sides,
 * or top/bottom), the middle segment crosses at halfway plus `bend`. When the boxes overlap on that
 * axis it tries the other one; null when they overlap on both (the caller draws a straight line).
 */
function stepGeometry(
   fromInfo: EndInfo,
   toInfo: EndInfo,
   arrow: Pick<ArrowElement, "bend" | "heads">,
   strokeW: number,
): ArrowGeo | null {
   const ca = fromInfo.kind === "point" ? fromInfo.p : center(fromInfo.box);
   const cb = toInfo.kind === "point" ? toInfo.p : center(toInfo.box);
   const d = sub(cb, ca);
   const axes: Axis[] = Math.abs(d.x) >= Math.abs(d.y) ? ["x", "y"] : ["y", "x"];
   for (const k of axes) {
      const sign = Math.sign(d[k]) || 1;
      const a = sideOf(fromInfo, k, sign);
      const b = sideOf(toInfo, k, -sign);
      if ((b[k] - a[k]) * sign < 0) continue;
      const o = other(k);
      const t = clampTrunk(a, b, k, (a[k] + b[k]) / 2 + arrow.bend);
      const raw = Math.abs(a[o] - b[o]) < 0.5 ? [a, b] : [a, at(k, t, a[o]), at(k, t, b[o]), b];
      const pts = raw.filter((p, i) => i === 0 || len(sub(p, raw[i - 1]!)) > 0.01);
      const mid =
         pts.length > 2 ? at(k, t, (a[o] + b[o]) / 2) : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const heads = headsPath(arrow.heads, a, b, pts.at(-2)!, pts[1]!, strokeW);
      return { a, b, ctrl: mid, mid, path: roundedPath(pts), heads, step: { pts, axis: k } };
   }
   return null;
}

/** `t` held between the ends on axis `k`, so the middle segment never runs past an end. */
function clampTrunk(a: Pt, b: Pt, k: Axis, t: number) {
   return Math.min(Math.max(t, Math.min(a[k], b[k])), Math.max(a[k], b[k]));
}

/** A polyline's SVG path, each corner rounded (radius at most half of either segment). */
function roundedPath(pts: Pt[]): string {
   const p0 = pts[0]!;
   let d = `M ${p0.x} ${p0.y}`;
   for (let i = 1; i < pts.length - 1; i++) {
      const [prev, p, next] = [pts[i - 1]!, pts[i]!, pts[i + 1]!];
      const lin = len(sub(p, prev));
      const lout = len(sub(next, p));
      const r = Math.min(STEP_RADIUS, lin / 2, lout / 2);
      const before = { x: p.x + ((prev.x - p.x) / lin) * r, y: p.y + ((prev.y - p.y) / lin) * r };
      const after = { x: p.x + ((next.x - p.x) / lout) * r, y: p.y + ((next.y - p.y) / lout) * r };
      d += ` L ${before.x} ${before.y} Q ${p.x} ${p.y} ${after.x} ${after.y}`;
   }
   const last = pts.at(-1)!;
   return `${d} L ${last.x} ${last.y}`;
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
   const pointAt = (t: number) => ({
      x: (1 - t) ** 2 * geo.a.x + 2 * (1 - t) * t * geo.ctrl.x + t ** 2 * geo.b.x,
      y: (1 - t) ** 2 * geo.a.y + 2 * (1 - t) * t * geo.ctrl.y + t ** 2 * geo.b.y,
   });
   const pts = geo.step?.pts ?? [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1].map(pointAt);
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

/**
 * The bend for a dragged middle handle at `p`. A line: 0 (straight) near the straight line. A step
 * line (`geo.step`): the middle segment's offset from halfway, held between the ends, 0 near it.
 */
export function bendFromHandle(geo: ArrowGeo, p: Pt): number {
   if (!geo.step) return bendFromPoint(geo.a, geo.b, p);
   const { a, b } = geo;
   const k = geo.step.axis;
   const half = (a[k] + b[k]) / 2;
   const bend = clampTrunk(a, b, k, p[k]) - half;
   return Math.abs(bend) < 6 ? 0 : Math.round(bend);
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
