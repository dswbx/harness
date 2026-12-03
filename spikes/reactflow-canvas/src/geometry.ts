import { type ArrowEnd, type ArrowShape, type Doc, isArrow, isBound } from "./doc";
import { boxOf } from "./store";

export type Pt = { x: number; y: number };
export type Box = { x: number; y: number; w: number; h: number };
type EndInfo = { kind: "point"; p: Pt } | { kind: "box"; box: Box; ellipse: boolean };

const sub = (a: Pt, b: Pt) => ({ x: a.x - b.x, y: a.y - b.y });
const len = (a: Pt) => Math.hypot(a.x, a.y);
const mid = (a: Pt, b: Pt) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const center = (b: Box) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

function inside(p: Pt, b: Box, ellipse: boolean, pad = 0) {
  if (ellipse) {
    const c = center(b);
    const rx = b.w / 2 + pad;
    const ry = b.h / 2 + pad;
    return ((p.x - c.x) / rx) ** 2 + ((p.y - c.y) / ry) ** 2 <= 1;
  }
  return p.x >= b.x - pad && p.x <= b.x + b.w + pad && p.y >= b.y - pad && p.y <= b.y + b.h + pad;
}

/** Top-most non-arrow shape at a flow point. */
export function hitTest(doc: Doc, p: Pt, exclude?: Set<string>): string | null {
  for (let i = doc.shapes.length - 1; i >= 0; i--) {
    const s = doc.shapes[i];
    if (isArrow(s) || exclude?.has(s.id)) continue;
    if (inside(p, boxOf(s), s.type === "ellipse", 4)) return s.id;
  }
  return null;
}

export function shapesInRect(doc: Doc, r: Box) {
  const inside: string[] = [];
  const touching: string[] = [];
  for (const s of doc.shapes) {
    if (isArrow(s)) continue;
    const b = boxOf(s);
    const overlaps = b.x < r.x + r.w && b.x + b.w > r.x && b.y < r.y + r.h && b.y + b.h > r.y;
    if (!overlaps) continue;
    touching.push(s.id);
    if (b.x >= r.x && b.y >= r.y && b.x + b.w <= r.x + r.w && b.y + b.h <= r.y + r.h) inside.push(s.id);
  }
  return { inside, touching };
}

export function resolveEnd(doc: Doc, end: ArrowEnd, boxes?: Map<string, Box>): EndInfo {
  if (!isBound(end)) return { kind: "point", p: end };
  const s = doc.shapes.find((x) => x.id === end.shape);
  if (!s || isArrow(s)) return { kind: "point", p: { x: 0, y: 0 } };
  return { kind: "box", box: boxes?.get(s.id) ?? boxOf(s), ellipse: s.type === "ellipse" };
}

/** Point where the line from `toward` to the shape center leaves the shape, minus a small gap. */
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

export type ArrowGeo = { a: Pt; b: Pt; ctrl: Pt; mid: Pt; perp: Pt; path: string; heads: string };

export function arrowGeometry(fromInfo: EndInfo, toInfo: EndInfo, arrow: Pick<ArrowShape, "bend" | "head">, strokeW: number): ArrowGeo {
  const ca = fromInfo.kind === "point" ? fromInfo.p : center(fromInfo.box);
  const cb = toInfo.kind === "point" ? toInfo.p : center(toInfo.box);
  const perpOf = (p: Pt, q: Pt) => {
    const d = sub(q, p);
    const l = len(d) || 1;
    return { x: -d.y / l, y: d.x / l };
  };
  // First pass: aim at the bent midpoint of the center line so curved arrows leave the shape in the right place.
  const p0 = perpOf(ca, cb);
  const m0 = mid(ca, cb);
  const aim = { x: m0.x + p0.x * arrow.bend, y: m0.y + p0.y * arrow.bend };
  const a = clip(fromInfo, arrow.bend ? aim : cb, 6);
  const b = clip(toInfo, arrow.bend ? aim : ca, 6);
  const perp = perpOf(a, b);
  const m = mid(a, b);
  const midPt = { x: m.x + perp.x * arrow.bend, y: m.y + perp.y * arrow.bend };
  // Quadratic bezier passes through midPt at t=0.5 when ctrl = 2*midPt - m.
  const ctrl = { x: 2 * midPt.x - m.x, y: 2 * midPt.y - m.y };
  const path = arrow.bend ? `M ${a.x} ${a.y} Q ${ctrl.x} ${ctrl.y} ${b.x} ${b.y}` : `M ${a.x} ${a.y} L ${b.x} ${b.y}`;

  const head = (tip: Pt, from: Pt) => {
    const d = sub(tip, from);
    const l = len(d) || 1;
    const u = { x: d.x / l, y: d.y / l };
    const size = 10 + strokeW * 2.2;
    const back = { x: tip.x - u.x * size, y: tip.y - u.y * size };
    const w = size * 0.55;
    return `M ${back.x + -u.y * w} ${back.y + u.x * w} L ${tip.x} ${tip.y} L ${back.x - -u.y * w} ${back.y - u.x * w}`;
  };
  const tangentFrom = arrow.bend ? ctrl : a;
  const tangentTo = arrow.bend ? ctrl : b;
  let heads = "";
  if (arrow.head !== "none") heads += head(b, tangentFrom);
  if (arrow.head === "both") heads += ` ${head(a, tangentTo)}`;
  return { a, b, ctrl, mid: midPt, perp, path, heads };
}

/** Bend value for a dragged midpoint handle. */
export function bendFromPoint(a: Pt, b: Pt, p: Pt): number {
  const d = sub(b, a);
  const l = len(d) || 1;
  const perp = { x: -d.y / l, y: d.x / l };
  const m = mid(a, b);
  const bend = (p.x - m.x) * perp.x + (p.y - m.y) * perp.y;
  return Math.abs(bend) < 6 ? 0 : Math.round(bend);
}
