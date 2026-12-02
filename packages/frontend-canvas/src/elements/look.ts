import type { CanvasElement, COLORS } from "../doc/schema";

// How elements look: the palette, stroke widths and font sizes. Colors are CSS variables
// (`canvas.css`), so they follow the app's light and dark mode.

export type ColorName = (typeof COLORS)[number];
export type Fill = "none" | "semi" | "solid";
export type Size = "s" | "m" | "l" | "xl";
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
export const FONT: Record<Size, number> = { s: 16, m: 22, l: 30, xl: 44 };
/** Line height of text and labels, relative to the font size. */
export const LEADING = 1.35;

export const strokeColor = (c: ColorName) => `var(--cv-${c})`;

export function fillColor(c: ColorName, fill: Fill): string {
   if (fill === "none") return "transparent";
   if (fill === "semi") return `color-mix(in oklab, var(--cv-${c}) 16%, transparent)`;
   return `color-mix(in oklab, var(--cv-${c}) 38%, var(--background))`;
}

/** The font size key for a text's `fontSize`, when it is one of the presets. */
export const sizeOfFont = (px: number): Size | undefined =>
   (Object.keys(FONT) as Size[]).find((k) => FONT[k] === px);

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
   return {
      color: e.style.color ?? "white",
      fill: e.style.fill ?? "none",
      strokeWidth: e.style.strokeWidth ?? "s",
      size: e.style.size ?? "m",
   };
}
