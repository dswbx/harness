import type { AttachmentInput } from "@harness/api";
import { touches } from "../agent/area";
import { areaText, base64, elementLines, elementName } from "../chat/selection";
import {
   type CanvasDoc,
   type CanvasElement,
   isArrow,
   isBound,
   type PinAnchor,
} from "../doc/schema";
import { type Box, liveBox, type Sizes } from "../elements/geometry";
import { anchorBox, isPin } from "../elements/pin";

// The context a new side chat starts with: what is near its pin. Sent once, as a Markdown file with
// the first message; later messages carry none (the Agent can call `canvas_get`).

/** Elements within this many canvas px of the pin's element, area or point count as nearby. */
export const NEARBY_RADIUS = 600;
/** The most elements taken by distance alone (nearest first). */
const NEAR_MAX = 30;

/**
 * Why an element is in a side chat's context: the element the pin is on, inside the pinned area,
 * within `NEARBY_RADIUS`, or connected by an arrow to one of those.
 */
export type NearbyWhy = "pinned" | "in area" | "nearby" | "arrow";
export type NearbyItem = { el: CanvasElement; why: NearbyWhy };

/** The distance between two boxes in px: 0 when they touch or overlap. */
export function boxGap(a: Box, b: Box): number {
   const dx = Math.max(0, a.x - (b.x + b.w), b.x - (a.x + a.w));
   const dy = Math.max(0, a.y - (b.y + b.h), b.y - (a.y + a.h));
   return Math.hypot(dx, dy);
}

/**
 * What is near a pin on `anchor`: the pinned element (or the elements in the pinned area), the
 * elements within `radius` of it (nearest first), and the elements an arrow connects to any of
 * those. Each element once; arrows and pins are not listed (each listed element names its arrows).
 */
export function nearbyOf(
   doc: CanvasDoc,
   anchor: PinAnchor,
   sizes?: Sizes,
   radius = NEARBY_RADIUS,
): NearbyItem[] {
   const items: NearbyItem[] = [];
   const taken = new Set<string>();
   const add = (el: CanvasElement, why: NearbyWhy) => {
      if (taken.has(el.id) || isPin(el) || isArrow(el)) return;
      taken.add(el.id);
      items.push({ el, why });
   };
   const shapes = doc.elements.filter((e) => !isPin(e) && !isArrow(e));
   const box = anchorBox(doc, anchor, sizes);
   if (!box) return items;
   if ("element" in anchor) {
      const el = shapes.find((e) => e.id === anchor.element);
      if (el) add(el, "pinned");
   } else if ("area" in anchor) {
      for (const e of shapes) if (touches(liveBox(e, sizes), anchor.area)) add(e, "in area");
   }
   shapes
      .filter((e) => !taken.has(e.id))
      .map((e) => ({ e, d: boxGap(box, liveBox(e, sizes)) }))
      .filter((x) => x.d <= radius)
      .sort((a, b) => a.d - b.d)
      .slice(0, NEAR_MAX)
      .forEach(({ e }) => add(e, "nearby"));
   // One hop along arrows from what is in so far.
   const core = new Set(taken);
   const byId = new Map(doc.elements.map((e) => [e.id, e]));
   for (const a of doc.elements) {
      if (!isArrow(a)) continue;
      const ends = [a.from, a.to].flatMap((end) => (isBound(end) ? [end.element] : []));
      if (!ends.some((id) => core.has(id))) continue;
      for (const id of ends) {
         const el = byId.get(id);
         if (el) add(el, "arrow");
      }
   }
   return items;
}

/** Where a pin is, for people: "on Bike trip", "on an area", "on a point". */
export function anchorLabel(doc: CanvasDoc, anchor: PinAnchor): string {
   if ("element" in anchor) {
      const el = doc.elements.find((e) => e.id === anchor.element);
      return el ? `on ${elementName(el)}` : "on a deleted element";
   }
   return "area" in anchor ? "on an area" : "on a point";
}

/** Where a pin is, for the Agent. */
function anchorPlace(doc: CanvasDoc, anchor: PinAnchor): string {
   if ("element" in anchor) {
      const el = doc.elements.find((e) => e.id === anchor.element);
      return el ? `to the element \`${el.id}\` (${el.type})` : "to an element that is gone";
   }
   if ("area" in anchor) return `to the area ${areaText(anchor.area)}`;
   return `at the point x ${Math.round(anchor.x)}, y ${Math.round(anchor.y)}`;
}

/** The context file of a new side chat. */
export function nearbyMarkdown(
   doc: CanvasDoc,
   anchor: PinAnchor,
   items: readonly NearbyItem[],
): string {
   const lines = [
      "# Canvas side chat",
      "",
      `The user started this side chat from a pin on the board, ${anchorPlace(doc, anchor)}. Positions and sizes are canvas px.`,
      "",
      items.length
         ? `Below: what the pin is on, the elements within ${NEARBY_RADIUS} px of it, and the elements an arrow connects to them. Later messages carry no board context: use \`canvas_get\` to read more.`
         : `Nothing is on the board within ${NEARBY_RADIUS} px of the pin. Use \`canvas_get\` to read the board.`,
      "",
      ...items.flatMap((i) => elementLines(doc, i.el, i.why)),
   ];
   return `${lines.join("\n").trimEnd()}\n`;
}

/** The context file as a pasted Markdown attachment. */
export function nearbyAttachment(
   doc: CanvasDoc,
   anchor: PinAnchor,
   items: readonly NearbyItem[],
): AttachmentInput {
   return {
      type: "data",
      name: "canvas-side-chat.md",
      mime: "text/markdown",
      data: base64(nearbyMarkdown(doc, anchor, items)),
   };
}
