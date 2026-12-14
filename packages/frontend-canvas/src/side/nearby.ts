import type { AttachmentInput } from "@harness/api";
import { touches } from "../agent/area";
import { foldedMembers, subcanvasDoc } from "../doc/frames";
import { type Box, liveBox, type Sizes } from "../doc/geometry";
import { anchorBox, anchorSpace, isPin, type PinElement, pinSpace } from "../doc/pin";
import {
   type CanvasDoc,
   type CanvasElement,
   isArrow,
   isBound,
   type PinAnchor,
} from "../doc/schema";
import {
   type Area,
   areaText,
   base64,
   elementLines,
   elementName,
   openSubcanvas,
   subcanvasMarkdown,
} from "../doc/selection";

// The context a new side chat starts with: what is near its pin. Sent once, as a Markdown file with
// the first message; later messages carry only where the user is (`whereMarkdown`), when that is
// not plainly the board.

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
 * Only what is in the anchor's space (`anchorSpace`; `frameId`: the pin's, or the subcanvas a new
 * one is made in): in a subcanvas (a collapsed frame), its members; else the board, without the
 * members of subcanvases.
 */
export function nearbyOf(
   doc: CanvasDoc,
   anchor: PinAnchor,
   sizes?: Sizes,
   frameId?: string | null,
   radius = NEARBY_RADIUS,
): NearbyItem[] {
   const items: NearbyItem[] = [];
   const taken = new Set<string>();
   const add = (el: CanvasElement, why: NearbyWhy) => {
      if (taken.has(el.id) || isPin(el) || isArrow(el)) return;
      taken.add(el.id);
      items.push({ el, why });
   };
   const folded = foldedMembers(doc);
   const space = anchorSpace(doc, anchor, frameId, folded);
   const here = (e: CanvasElement) => (folded.get(e.id) ?? null) === space;
   const shapes = doc.elements.filter((e) => !isPin(e) && !isArrow(e) && here(e));
   // In a subcanvas the pinned member's own box (the board draws the pin at its card).
   const pinned = space && "element" in anchor ? shapes.find((e) => e.id === anchor.element) : null;
   const box = pinned ? liveBox(pinned, sizes) : anchorBox(doc, anchor, sizes, space);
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
      if (!isArrow(a) || !here(a)) continue;
      const ends = [a.from, a.to].flatMap((end) => (isBound(end) ? [end.element] : []));
      if (!ends.some((id) => core.has(id))) continue;
      for (const id of ends) {
         const el = byId.get(id);
         if (el && here(el)) add(el, "arrow");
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

/** Where a pin is, for the Agent; a point or an area shifted by `-o` (a subcanvas's origin). */
function anchorPlace(doc: CanvasDoc, anchor: PinAnchor, o = { x: 0, y: 0 }): string {
   if ("element" in anchor) {
      const el = doc.elements.find((e) => e.id === anchor.element);
      return el ? `to the element \`${el.id}\` (${el.type})` : "to an element that is gone";
   }
   if ("area" in anchor)
      return `to the area ${areaText({ ...anchor.area, x: anchor.area.x - o.x, y: anchor.area.y - o.y })}`;
   return `at the point x ${Math.round(anchor.x - o.x)}, y ${Math.round(anchor.y - o.y)}`;
}

/** The context file of a new side chat (`frameId`: as in `nearbyOf`). */
export function nearbyMarkdown(
   doc: CanvasDoc,
   anchor: PinAnchor,
   items: readonly NearbyItem[],
   frameId?: string | null,
): string {
   // A pin in a subcanvas: the subcanvas's members, in its local coordinates.
   const space = anchorSpace(doc, anchor, frameId);
   const local = space ? subcanvasDoc(doc, space) : doc;
   const origin = (space && doc.elements.find((e) => e.id === space)) || { x: 0, y: 0 };
   const byId = new Map(local.elements.map((e) => [e.id, e]));
   const where = space
      ? `The pin is in subcanvas \`${space}\` (a collapsed frame): its members are not on the board. Positions and sizes are its local canvas px (0, 0 is the frame's top-left corner). Give \`in: "${space}"\` to \`canvas_get\`, \`canvas_edit\` and \`canvas_view\` to work in it.`
      : "Positions and sizes are canvas px.";
   const read = space ? `\`canvas_get\` with \`in: "${space}"\`` : "`canvas_get`";
   const lines = [
      "# Canvas side chat",
      "",
      `The user started this side chat from a pin ${space ? "in the subcanvas" : "on the board"}, ${anchorPlace(doc, anchor, origin)}. ${where}`,
      "",
      items.length
         ? `Below: what the pin is on, the elements within ${NEARBY_RADIUS} px of it, and the elements an arrow connects to them. Later messages carry no board context: use ${read} to read more.`
         : `Nothing is ${space ? "in the subcanvas" : "on the board"} within ${NEARBY_RADIUS} px of the pin. Use ${read} to read ${space ? "it" : "the board"}.`,
      "",
      ...items.flatMap((i) => elementLines(local, byId.get(i.el.id) ?? i.el, i.why)),
   ];
   return `${lines.join("\n").trimEnd()}\n`;
}

/** The context file as a pasted Markdown attachment. */
export function nearbyAttachment(
   doc: CanvasDoc,
   anchor: PinAnchor,
   items: readonly NearbyItem[],
   frameId?: string | null,
): AttachmentInput {
   return {
      type: "data",
      name: "canvas-side-chat.md",
      mime: "text/markdown",
      data: base64(nearbyMarkdown(doc, anchor, items, frameId)),
   };
}

/**
 * Where the user is, for a later message of pin `pin`'s side chat, or null when there is nothing to
 * say (no subcanvas open and the pin on the board). With subcanvas `openFrame` open: that subcanvas
 * (the user works in it, wherever the pin is). Else, with the pin in a subcanvas: the user sees the
 * board. So "put it on the canvas" goes where the user looks, not where the chat started.
 */
export function whereMarkdown(
   doc: CanvasDoc,
   pin: PinElement,
   openFrame: string | null,
   visible: Area,
): string | null {
   const open = openSubcanvas(doc, openFrame);
   const space = pinSpace(doc, pin);
   const spaceName = () => {
      const f = doc.elements.find((e) => e.id === space);
      return f && "name" in f && f.name ? ` "${f.name}"` : "";
   };
   const pinText = space
      ? `This side chat's pin is in subcanvas \`${space}\`${spaceName()}.`
      : "This side chat's pin is on the board.";
   if (open)
      return `${subcanvasMarkdown(doc, open, visible)}${space === open.id ? "" : `\n${pinText} The user works in the open subcanvas now: put new elements there unless they say otherwise.\n`}`;
   if (!space) return null;
   return `# On the board\n\nNo subcanvas is open: the user sees the board. Positions and sizes are canvas px; leave out \`in\` to work on the board. ${pinText} Pass \`in: "${space}"\` only to work there.\n`;
}

/** `whereMarkdown` as a pasted Markdown attachment, or null. */
export function whereAttachment(
   doc: CanvasDoc,
   pin: PinElement,
   openFrame: string | null,
   visible: Area,
): AttachmentInput | null {
   const text = whereMarkdown(doc, pin, openFrame, visible);
   return text
      ? { type: "data", name: "canvas-where.md", mime: "text/markdown", data: base64(text) }
      : null;
}
