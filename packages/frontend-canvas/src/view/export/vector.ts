// A standalone vector SVG of board shapes (pure: the DOM reading is in `capture.ts`). Colors are
// plain hex with an opacity, so the file looks the same outside the app (no CSS variables).

/** A color as SVG paint: `none` when fully transparent. */
export type Paint = { color: string; opacity: number };

const hex2 = (n: number) =>
   Math.round(Math.min(255, Math.max(0, n)))
      .toString(16)
      .padStart(2, "0");

/** 0..255 channels (alpha too) as SVG paint. */
export function paintOf(r: number, g: number, b: number, a: number): Paint {
   if (a <= 0) return { color: "none", opacity: 1 };
   return {
      color: `#${hex2(r)}${hex2(g)}${hex2(b)}`,
      opacity: Math.round((a / 255) * 1000) / 1000,
   };
}

/**
 * `rgb(...)`, `rgba(...)` or `color(srgb ...)` (what computed styles give) as 0..255 channels and
 * alpha; null for other forms.
 */
export function parseCssColor(v: string): [number, number, number, number] | null {
   const s = v.trim().toLowerCase();
   if (s === "transparent") return [0, 0, 0, 0];
   const rgb = /^rgba?\(([^)]*)\)$/.exec(s);
   const srgb = /^color\(srgb\s+([^)]*)\)$/.exec(s);
   const body = rgb?.[1] ?? srgb?.[1];
   if (body === undefined) return null;
   const parts = body.split(/[\s,/]+/).filter(Boolean);
   if (parts.length < 3 || parts.length > 4) return null;
   const channel = (p: string) =>
      p.endsWith("%")
         ? (Number.parseFloat(p) / 100) * 255
         : Number.parseFloat(p) * (srgb ? 255 : 1);
   const alpha = (p: string | undefined) =>
      p === undefined ? 1 : p.endsWith("%") ? Number.parseFloat(p) / 100 : Number.parseFloat(p);
   const [r, g, b] = parts.slice(0, 3).map(channel) as [number, number, number];
   const a = alpha(parts[3]);
   if (![r, g, b, a].every(Number.isFinite)) return null;
   return [r, g, b, Math.min(1, Math.max(0, a)) * 255];
}

/** One shape: a tag and its attributes (geometry and paint), as copied from the board. */
export type VectorShape = { tag: string; attrs: Record<string, string> };
/** Shapes moved by `x`, `y` (an element's origin, or 0 for arrows drawn in canvas px). */
export type VectorGroup = { x: number; y: number; shapes: VectorShape[] };

const esc = (v: string) =>
   v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const num = (n: number) => String(Math.round(n * 100) / 100);
/** Tags and attribute names copied into the file: shapes only, no scripts or links. */
const TAGS = new Set(["path", "rect", "ellipse", "circle", "line", "polyline", "polygon"]);
const ATTR = /^[a-z][a-z-]*$/;

/**
 * The SVG file: `width`×`height`, a `ground` rect (none: transparent), each group translated so
 * that canvas point (`ox`, `oy`) is at the top left.
 */
export function vectorSvg(opts: {
   width: number;
   height: number;
   ox: number;
   oy: number;
   ground: Paint | null;
   groups: readonly VectorGroup[];
}): string {
   const { width, height, ox, oy, ground, groups } = opts;
   const out = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${num(width)}" height="${num(height)}" viewBox="0 0 ${num(width)} ${num(height)}">`,
   ];
   if (ground && ground.color !== "none")
      out.push(
         `<rect width="100%" height="100%" fill="${esc(ground.color)}"${ground.opacity < 1 ? ` fill-opacity="${ground.opacity}"` : ""}/>`,
      );
   for (const g of groups) {
      const shapes = g.shapes.filter((s) => TAGS.has(s.tag));
      if (!shapes.length) continue;
      out.push(`<g transform="translate(${num(g.x - ox)} ${num(g.y - oy)})">`);
      for (const s of shapes) {
         const attrs = Object.entries(s.attrs)
            .filter(([k]) => ATTR.test(k) && !k.startsWith("on"))
            .map(([k, v]) => ` ${k}="${esc(v)}"`)
            .join("");
         out.push(`<${s.tag}${attrs}/>`);
      }
      out.push("</g>");
   }
   out.push("</svg>");
   return out.join("\n");
}
