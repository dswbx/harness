import type { CanvasElement, COLORS } from "./schema";

// How elements look: the palette, stroke widths and font sizes. Colors are CSS variables
// (`canvas.css`), so they follow the app's light and dark mode.

export type ColorName = (typeof COLORS)[number];
export type Fill = "none" | "semi" | "solid";
/** The size presets, smallest first. */
export const SIZES = ["s", "m", "l", "xl"] as const;
export type Size = (typeof SIZES)[number];
export type Align = "start" | "middle" | "end";
export type Weight = "normal" | "bold";
export type Heads = "none" | "start" | "end" | "both";

/** The name the style panel shows: `white` is the ink color (dark in light mode). */
export const COLOR_LABEL: Record<ColorName, string> = {
   white: "Ink",
   grey: "Grey",
   violet: "Violet",
   blue: "Blue",
   lightblue: "Light blue",
   green: "Green",
   yellow: "Yellow",
   orange: "Orange",
   red: "Red",
   pink: "Pink",
};

export const STROKE: Record<Size, number> = { s: 2, m: 3.5, l: 5, xl: 10 };
/** Stroke width of an icon, in the icon's own 24-unit grid (Lucide's default is 2). */
export const ICON_STROKE: Record<Size, number> = { s: 2, m: 3, l: 4, xl: 6 };
export const FONT: Record<Size, number> = { s: 16, m: 22, l: 30, xl: 44 };
/** Line height of text and labels, relative to the font size. */
export const LEADING = 1.35;

export const strokeColor = (c: ColorName) => `var(--cv-${c})`;

export function fillColor(c: ColorName, fill: Fill): string {
   if (fill === "none") return "transparent";
   if (fill === "semi") return `color-mix(in oklab, var(--cv-${c}) 16%, transparent)`;
   return `color-mix(in oklab, var(--cv-${c}) 38%, var(--background))`;
}

/**
 * How an icon on a shape (`shape` not `none`) is painted: `none` a ring, `semi` a tint, `solid` the
 * full color with the glyph in the board's ground. Mixed with the ground, never see-through, so an
 * icon on a shape's edge hides the line under it. The bare glyph (no shape) is the color alone.
 */
export function iconPaint(
   c: ColorName,
   shape: "none" | "circle" | "square",
   fill: Fill,
): { glyph: string; background?: string; ring: boolean } {
   const color = strokeColor(c);
   if (shape === "none") return { glyph: color, ring: false };
   if (fill === "semi")
      return {
         glyph: color,
         background: `color-mix(in oklab, ${color} 16%, var(--background))`,
         ring: false,
      };
   if (fill === "solid") return { glyph: "var(--background)", background: color, ring: false };
   return { glyph: color, background: "var(--background)", ring: true };
}

/** The font size key for a text's `fontSize`, when it is one of the presets. */
export const sizeOfFont = (px: number): Size | undefined => SIZES.find((k) => FONT[k] === px);

/** Style for new elements; the style panel edits it while nothing is selected. */
export type StyleDefaults = {
   color: ColorName;
   fill: Fill;
   strokeWidth: Size;
   size: Size;
   weight: Weight;
   align: Align;
   heads: Heads;
};

export const DEFAULT_STYLE: StyleDefaults = {
   color: "white",
   fill: "none",
   strokeWidth: "s",
   size: "m",
   weight: "normal",
   align: "start",
   heads: "end",
};

/** The element's style with defaults for missing fields. */
export function styleOf(e: CanvasElement): {
   color: ColorName;
   fill: Fill;
   strokeWidth: Size;
   size: Size;
} {
   // An element of an unknown type may have no style.
   const st = e.style ?? {};
   return {
      color: st.color ?? "white",
      fill: st.fill ?? "none",
      strokeWidth: st.strokeWidth ?? "s",
      size: st.size ?? "m",
   };
}

/** What a placeholder says for an element of a type this build does not know. */
export const unknownLabel = (type: string) => `Unknown element: ${type}. Open in a newer version.`;
