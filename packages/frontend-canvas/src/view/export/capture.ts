import { htmlSvg, inlineContent, pageCss, type Svg } from "@harness/frontend-kit/artifacts";
import { pointEnd } from "../../board/flow";
import { clipBox, clipInset } from "../../doc/frames";
import { type Box, union } from "../../doc/geometry";
import { boxOf, type CanvasDoc, type CanvasElement, isArrow } from "../../doc/schema";
import { intersect, padded, wholePx } from "./scope";
import { type Paint, paintOf, parseCssColor, type VectorGroup, type VectorShape } from "./vector";

// Pictures of board elements from the board on screen. Raster: the nodes and edges of React Flow's
// viewport, cloned without the rest, moved so the export's box starts at the corner, drawn as HTML
// in an SVG (`htmlSvg`) for a PNG or JPEG. Vector: the shapes' own SVG, with plain colors.

/** The board's React Flow viewport in `wrap`, not an open subcanvas's (that is in a slot after it). */
function viewportOf(wrap: HTMLElement): HTMLElement {
   const rf = [...wrap.children].find((c) => c.classList.contains("react-flow"));
   const vp = rf?.querySelector<HTMLElement>(".react-flow__viewport");
   if (!vp) throw new Error("The board is not on screen.");
   return vp;
}

const nodeEl = (vp: HTMLElement, id: string) =>
   vp.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(id)}"]`);
const edgeEl = (vp: HTMLElement, id: string) =>
   vp.querySelector<SVGGElement>(`.react-flow__edge[data-id="${CSS.escape(id)}"]`);

/** What the picture leaves out: selection outlines, resize and arrow handles, hover marks. */
const DROP = ".react-flow__resize-control, .react-flow__handle, .cv-arrow-handle, .cv-sel-halo";
const DROP_CLASSES = ["selected", "is-selected", "is-editing", "cv-drop-target"];

function clean(el: Element) {
   for (const x of el.querySelectorAll(DROP)) x.remove();
   for (const c of DROP_CLASSES) {
      el.classList.remove(c);
      for (const x of el.querySelectorAll(`.${c}`)) x.classList.remove(c);
   }
}

/**
 * The box of the elements as drawn, canvas px: their boxes from the document (`fromDoc`) and what
 * their nodes draw outside them (a brace's label beside it), edge labels too. A member of an open
 * frame counts only inside the frame.
 */
export function drawnBounds(
   wrap: HTMLElement,
   doc: CanvasDoc,
   els: readonly CanvasElement[],
   edgeIds: ReadonlySet<string>,
   fromDoc: Box | null,
): Box | null {
   const vp = viewportOf(wrap);
   const r = vp.getBoundingClientRect();
   const zoom = vp.offsetWidth ? r.width / vp.offsetWidth : 1;
   const toFlow = (s: DOMRect): Box => ({
      x: (s.left - r.left) / zoom,
      y: (s.top - r.top) / zoom,
      w: s.width / zoom,
      h: s.height / zoom,
   });
   const boxes: Box[] = fromDoc ? [fromDoc] : [];
   for (const el of els) {
      if (isArrow(el)) continue;
      const n = nodeEl(vp, el.id);
      if (!n) continue;
      const clip = clipBox(doc, el.id);
      // Two levels: a label outside its box sits there. Deeper content scrolls inside its card.
      for (const part of [n, ...n.children, ...[...n.children].flatMap((c) => [...c.children])]) {
         // Resize handles stick out of a selected element: not part of the picture.
         if (part.matches(DROP)) continue;
         const s = part.getBoundingClientRect();
         if (!s.width || !s.height) continue;
         const b = toFlow(s);
         boxes.push(clip ? intersect(b, clip) : b);
      }
   }
   const labels = vp.querySelector(".react-flow__edgelabel-renderer");
   for (const l of labels?.children ?? []) {
      const id = l.getAttribute("data-element");
      if (id && edgeIds.has(id) && !l.matches(DROP)) boxes.push(toFlow(l.getBoundingClientRect()));
   }
   return wholePx(union(boxes.filter((b) => b.w > 0 && b.h > 0)));
}

/** A prepared raster picture: the clone is made once, `svg` draws it for a box (padding changes). */
export type Raster = { svg: (bounds: Box, pad: number) => Svg };

/**
 * Clones the nodes of `ids` and the edges of `edgeIds` (with their labels) from the board in
 * `wrap`, frames, canvases and images inlined. Members of open frames are clipped to them, as on
 * the board when not selected.
 */
export async function prepareRaster(
   wrap: HTMLElement,
   doc: CanvasDoc,
   ids: ReadonlySet<string>,
   edgeIds: ReadonlySet<string>,
): Promise<Raster> {
   const vp = viewportOf(wrap);
   const byId = new Map(doc.elements.map((e) => [e.id, e]));
   const view = vp.cloneNode(false) as HTMLElement;
   for (const layer of vp.children) {
      const c = layer.classList;
      if (c.contains("react-flow__edges")) {
         const out = layer.cloneNode(false);
         for (const svg of layer.children) {
            const g = svg.querySelector(":scope > .react-flow__edge");
            const id = g?.getAttribute("data-id");
            // The marker definitions have no edge: kept.
            if (g && !(id && edgeIds.has(id))) continue;
            const copy = svg.cloneNode(true) as Element;
            clean(copy);
            out.appendChild(copy);
         }
         view.appendChild(out);
      } else if (c.contains("react-flow__edgelabel-renderer")) {
         const out = layer.cloneNode(false);
         for (const l of layer.children) {
            const id = l.getAttribute("data-element");
            if (!id || !edgeIds.has(id) || l.classList.contains("cv-arrow-handle")) continue;
            const copy = l.cloneNode(true) as HTMLElement;
            await inlineContent(l as HTMLElement, copy);
            clean(copy);
            out.appendChild(copy);
         }
         view.appendChild(out);
      } else if (c.contains("react-flow__nodes")) {
         const out = layer.cloneNode(false);
         for (const n of layer.children) {
            const id = n.getAttribute("data-id");
            if (!id || pointEnd(id) || !ids.has(id)) continue;
            const copy = n.cloneNode(true) as HTMLElement;
            await inlineContent(n as HTMLElement, copy);
            clean(copy);
            const el = byId.get(id);
            const cb = el ? clipBox(doc, id) : null;
            const inset = el && cb ? clipInset(cb, boxOf(el)) : null;
            copy.style.clipPath = inset ?? "";
            out.appendChild(copy);
         }
         view.appendChild(out);
      }
      // The viewport portal (group boxes) and the connection line stay out.
   }
   // The chain up to the board's root, for the board's CSS (`.harness-canvas .react-flow__node`).
   let top: HTMLElement = view;
   for (let p = vp.parentElement; p; p = p.parentElement) {
      const shell = p.cloneNode(false) as HTMLElement;
      shell.appendChild(top);
      top = shell;
      if (p === wrap) break;
   }
   const root = top;
   root.removeAttribute("tabindex");
   const css = pageCss();
   return {
      svg: (bounds, pad) => {
         const b = padded(bounds, pad);
         root.style.cssText = `position:relative;width:${b.w}px;height:${b.h}px;overflow:hidden;background:transparent`;
         view.style.transform = `translate(${-b.x}px, ${-b.y}px) scale(1)`;
         return htmlSvg(root, b.w, b.h, css);
      },
   };
}

/** The board's background as drawn (a CSS color the canvas takes). */
export const themeBackground = (wrap: HTMLElement): string =>
   getComputedStyle(wrap).backgroundColor || "#ffffff";

let probe: CanvasRenderingContext2D | null | undefined;

/** A computed CSS color as SVG paint; colors that are not rgb() or color(srgb) go through a canvas. */
export function cssPaint(v: string): Paint {
   if (!v || v === "none" || v.startsWith("url(")) return paintOf(0, 0, 0, 0);
   const parsed = parseCssColor(v);
   if (parsed) return paintOf(...parsed);
   if (probe === undefined) {
      const c = document.createElement("canvas");
      c.width = c.height = 1;
      probe = c.getContext("2d", { willReadFrequently: true });
   }
   if (!probe) return paintOf(0, 0, 0, 255);
   probe.clearRect(0, 0, 1, 1);
   probe.fillStyle = "rgba(0,0,0,0)";
   probe.fillStyle = v;
   probe.fillRect(0, 0, 1, 1);
   const [r = 0, g = 0, b = 0, a = 0] = probe.getImageData(0, 0, 1, 1).data;
   return paintOf(r, g, b, a);
}

const GEOMETRY = ["d", "x", "y", "width", "height", "rx", "ry", "cx", "cy", "r", "points"];

/** A shape of the board as a plain shape: its geometry and its computed paint. */
function shapeOf(s: SVGElement): VectorShape {
   const attrs: Record<string, string> = {};
   for (const a of GEOMETRY) {
      const v = s.getAttribute(a);
      if (v !== null) attrs[a] = v;
   }
   const cs = getComputedStyle(s);
   const fill = cssPaint(cs.fill);
   const stroke = cssPaint(cs.stroke);
   const num = (v: string, d: number) => {
      const n = Number.parseFloat(v);
      return Number.isFinite(n) ? n : d;
   };
   const fo = fill.opacity * num(cs.fillOpacity, 1);
   const so = stroke.opacity * num(cs.strokeOpacity, 1);
   attrs.fill = fill.color;
   if (fill.color !== "none" && fo < 1) attrs["fill-opacity"] = String(fo);
   attrs.stroke = stroke.color;
   if (stroke.color !== "none") {
      if (so < 1) attrs["stroke-opacity"] = String(so);
      attrs["stroke-width"] = String(num(cs.strokeWidth, 1));
      attrs["stroke-linecap"] = cs.strokeLinecap || "butt";
      attrs["stroke-linejoin"] = cs.strokeLinejoin || "miter";
   }
   return { tag: s.tagName.toLowerCase(), attrs };
}

/**
 * The vector groups of `els` (shapes and arrows only, see `vectorBlocker`), from the board on
 * screen: a shape's own SVG at its origin, an arrow's visible paths in canvas px.
 */
export function vectorGroups(wrap: HTMLElement, els: readonly CanvasElement[]): VectorGroup[] {
   const vp = viewportOf(wrap);
   const out: VectorGroup[] = [];
   for (const el of els) {
      if (isArrow(el)) {
         const g = edgeEl(vp, el.id);
         const paths = g?.querySelectorAll<SVGPathElement>(
            "path:not(.react-flow__edge-interaction):not(.cv-sel-halo)",
         );
         out.push({ x: 0, y: 0, shapes: [...(paths ?? [])].map(shapeOf) });
         continue;
      }
      const svg = nodeEl(vp, el.id)?.querySelector("svg");
      const shapes = [...(svg?.children ?? [])].filter(
         (c): c is SVGElement => c instanceof SVGElement,
      );
      out.push({ x: el.x, y: el.y, shapes: shapes.map(shapeOf) });
   }
   return out;
}
