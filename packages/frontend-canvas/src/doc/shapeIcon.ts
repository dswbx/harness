import { type Fill, FONT, type Size, STROKE, styleOf } from "./look";
import type { CanvasElement, IconAnchor, IconPlace, IconShape, VAlign } from "./schema";

// A rect's or ellipse's label place and its icon (schema `shapeFields`): defaults and geometry.

export type ShapeElement = Extract<CanvasElement, { type: "rect" | "ellipse" }>;
export type Align = "start" | "middle" | "end";

/** A shape's icon with its defaults filled in. */
export type ShapeIcon = {
   name: string;
   at: IconAnchor;
   place: IconPlace;
   shape: IconShape;
   fill: Fill;
};

const COLS: Align[] = ["start", "middle", "end"];
const ROWS: VAlign[] = ["top", "middle", "bottom"];
const SPOTS: IconAnchor[][] = [
   ["top-left", "top", "top-right"],
   ["left", "center", "right"],
   ["bottom-left", "bottom", "bottom-right"],
];

/** The column (0-2) and row (0-2) of an anchor. */
export function cellOf(at: IconAnchor): [number, number] {
   for (let row = 0; row < 3; row++) {
      const col = SPOTS[row]!.indexOf(at);
      if (col >= 0) return [col, row];
   }
   return [0, 0];
}

/** The anchor at a column and row. */
export const spotAt = (col: number, row: number): IconAnchor => SPOTS[row]![col]!;

/** Where the shape's label sits, as one of the 9 spots. */
export function labelSpot(el: ShapeElement): IconAnchor {
   return spotAt(COLS.indexOf(el.align ?? "middle"), ROWS.indexOf(el.valign ?? "middle"));
}

/** The `align`, `valign` of a label spot. */
export function alignOfSpot(spot: IconAnchor): { align: Align; valign: VAlign } {
   const [col, row] = cellOf(spot);
   return { align: COLS[col]!, valign: ROWS[row]! };
}

/** The shape's icon, defaults filled in; null when it has none. */
export function shapeIconOf(el: ShapeElement): ShapeIcon | null {
   if (!el.icon) return null;
   return {
      name: el.icon,
      at: el.iconAt ?? "top-left",
      place: el.iconAt === "center" ? "inside" : (el.iconPlace ?? "inside"),
      shape: el.iconShape ?? "none",
      fill: el.iconFill ?? "none",
   };
}

/** Whether the icon sits in the label's line: inside, at the label's spot. */
export function iconInline(el: ShapeElement, icon = shapeIconOf(el)): boolean {
   return !!icon && icon.place === "inside" && icon.at === labelSpot(el);
}

/**
 * The icon's box side and glyph size for a label size: a shape around the glyph is bigger than the
 * bare glyph, which is a little bigger than the label's letters.
 */
export function iconSizes(size: Size, shape: IconShape): { box: number; glyph: number } {
   const font = FONT[size];
   if (shape === "none") {
      const g = Math.round(font * 1.1);
      return { box: g, glyph: g };
   }
   const box = Math.round(font * 1.45);
   return { box, glyph: Math.round(box * 0.56) };
}

/** Gap between an inside icon and the shape's edge (past the stroke), and an outside one and the box. */
const PAD = 8;
const GAP = 6;
const DIAG = Math.SQRT1_2;

/**
 * The top-left corner of an icon of side `box` that is not in the label's line, in the shape's own
 * px (0, 0 is its top-left corner). An ellipse's corner anchors are on its curve, not its box.
 */
export function iconOffset(
   el: ShapeElement,
   icon: ShapeIcon,
   box: number,
): { x: number; y: number } {
   const [col, row] = cellOf(icon.at);
   const { w, h } = el;
   const sw = STROKE[styleOf(el).strokeWidth];
   const corner = col !== 1 && row !== 1;
   const one = (c: number, len: number, curve: number) => {
      // The anchor on this axis: the box's edge or middle, or (an ellipse's corner) its curve.
      const p = curve ? len / 2 + (c - 1) * (len / 2) * DIAG : (c * len) / 2;
      const dir = c - 1;
      if (icon.place === "edge") return p - box / 2;
      if (icon.place === "outside") return null;
      if (dir === 0) return (len - box) / 2;
      if (curve) return p - box / 2 - dir * (box / 2 + PAD / 2);
      return dir < 0 ? PAD + sw : len - PAD - sw - box;
   };
   const curve = el.type === "ellipse" && corner ? 1 : 0;
   let x = one(col, w, curve);
   let y = one(row, h, curve);
   if (icon.place === "outside") {
      // Corners: flush with the side edge, above or below. Edge middles: out from that edge.
      if (corner) {
         x = col === 0 ? 0 : w - box;
         y = row === 0 ? -box - GAP : h + GAP;
      } else {
         x = col === 1 ? (w - box) / 2 : col === 0 ? -box - GAP : w + GAP;
         y = row === 1 ? (h - box) / 2 : row === 0 ? -box - GAP : h + GAP;
      }
   }
   return { x: x ?? 0, y: y ?? 0 };
}

/** How the label box lays out its text (and an inline icon): CSS flex values. */
export function labelLayout(el: ShapeElement, inline: boolean) {
   const [col, row] = cellOf(labelSpot(el));
   const flex = ["flex-start", "center", "flex-end"] as const;
   // An inline icon at the center goes above the label, like an app tile.
   const stacked = inline && col === 1 && row === 1;
   return {
      justifyContent: stacked ? "center" : flex[col]!,
      alignItems: stacked ? "center" : flex[row]!,
      flexDirection: stacked ? ("column" as const) : ("row" as const),
      textAlign: (["left", "center", "right"] as const)[col]!,
      gap: stacked ? "0.3em" : "0.4em",
   };
}
