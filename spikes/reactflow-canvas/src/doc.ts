// Our own document format. This is the source of truth; React Flow nodes and
// edges are derived from it (see flow.ts). Array order is z-order (last = top).

export type ColorName = "white" | "grey" | "violet" | "blue" | "lightblue" | "green" | "yellow" | "orange" | "red" | "pink";
export type Fill = "none" | "semi" | "solid";
export type Size = "s" | "m" | "l" | "xl";
export type Align = "start" | "middle" | "end";

export type GeoShape = {
  id: string;
  type: "rect" | "ellipse";
  x: number;
  y: number;
  w: number;
  h: number;
  color: ColorName;
  fill: Fill;
  strokeWidth: Size;
  label: string;
  size: Size;
};

export type TextShape = {
  id: string;
  type: "text";
  x: number;
  y: number;
  /** null = auto width (grows with text, no wrap). A number = fixed width, text wraps. */
  w: number | null;
  text: string;
  color: ColorName;
  size: Size;
  weight: "normal" | "bold";
  align: Align;
};

export type MarkdownShape = { id: string; type: "markdown"; x: number; y: number; w: number; h: number; text: string };
export type TerminalShape = { id: string; type: "terminal"; x: number; y: number; w: number; h: number; title: string };

/** An arrow end is bound to a shape (follows it) or loose at a point. */
export type ArrowEnd = { shape: string } | { x: number; y: number };

export type ArrowShape = {
  id: string;
  type: "arrow";
  from: ArrowEnd;
  to: ArrowEnd;
  /** Perpendicular offset of the curve midpoint, in px. 0 = straight. */
  bend: number;
  label: string;
  color: ColorName;
  strokeWidth: Size;
  head: "end" | "both" | "none";
};

export type Shape = GeoShape | TextShape | MarkdownShape | TerminalShape | ArrowShape;
export type BoxShape = Exclude<Shape, ArrowShape>;
export type ShapeType = Shape["type"];
export type Doc = { version: 1; shapes: Shape[] };

export const COLORS: Record<ColorName, { stroke: string; semi: string; solid: string }> = {
  white: { stroke: "#e8e8e8", semi: "rgba(232,232,232,0.10)", solid: "#4a4a4a" },
  grey: { stroke: "#9398a0", semi: "rgba(147,152,160,0.16)", solid: "#3d4047" },
  violet: { stroke: "#b48cf2", semi: "rgba(180,140,242,0.16)", solid: "#4b3670" },
  blue: { stroke: "#6c9cf7", semi: "rgba(108,156,247,0.16)", solid: "#2b4475" },
  lightblue: { stroke: "#5fc8f0", semi: "rgba(95,200,240,0.16)", solid: "#1f5068" },
  green: { stroke: "#5dc792", semi: "rgba(93,199,146,0.16)", solid: "#22513b" },
  yellow: { stroke: "#f2c94c", semi: "rgba(242,201,76,0.16)", solid: "#6a5718" },
  orange: { stroke: "#f2994a", semi: "rgba(242,153,74,0.16)", solid: "#6e4119" },
  red: { stroke: "#f06a6a", semi: "rgba(240,106,106,0.16)", solid: "#6c2828" },
  pink: { stroke: "#ee82c8", semi: "rgba(238,130,200,0.16)", solid: "#66304f" },
};

export const STROKE: Record<Size, number> = { s: 2, m: 3.5, l: 5, xl: 10 };
export const FONT: Record<Size, number> = { s: 16, m: 22, l: 30, xl: 44 };

let counter = 0;
export const newId = (prefix: string) => `${prefix}_${Date.now().toString(36)}${(counter++).toString(36)}`;

export const isArrow = (s: Shape): s is ArrowShape => s.type === "arrow";
export const isBound = (e: ArrowEnd): e is { shape: string } => "shape" in e;

/** Style defaults for new shapes; the style panel edits these when nothing is selected. */
export type StyleDefaults = {
  color: ColorName;
  fill: Fill;
  strokeWidth: Size;
  size: Size;
  weight: "normal" | "bold";
  align: Align;
};

export const DEFAULT_STYLE: StyleDefaults = { color: "white", fill: "none", strokeWidth: "s", size: "m", weight: "normal", align: "start" };

export function makeShape(type: Exclude<ShapeType, "arrow">, x: number, y: number, w: number, h: number, st: StyleDefaults): BoxShape {
  const id = newId(type);
  switch (type) {
    case "rect":
    case "ellipse":
      return { id, type, x, y, w, h, color: st.color, fill: st.fill, strokeWidth: st.strokeWidth, label: "", size: st.size };
    case "text":
      return { id, type, x, y, w: null, text: "", color: st.color, size: st.size, weight: st.weight, align: st.align };
    case "markdown":
      return { id, type, x, y, w, h, text: "## Notes\n\nDouble-click to edit. **Markdown** works:\n\n- lists\n- `code`\n" };
    case "terminal":
      return { id, type, x, y, w, h, title: "zsh" };
  }
}

export const DEFAULT_SIZE: Record<Exclude<ShapeType, "arrow">, [number, number]> = {
  rect: [160, 110],
  ellipse: [160, 110],
  text: [0, 0],
  markdown: [380, 280],
  terminal: [520, 300],
};

export function seedDoc(): Doc {
  return {
    version: 1,
    shapes: [
      { id: "r1", type: "rect", x: 80, y: 80, w: 200, h: 120, color: "blue", fill: "semi", strokeWidth: "s", label: "Main Thread idea", size: "m" },
      { id: "e1", type: "ellipse", x: 420, y: 60, w: 180, h: 140, color: "green", fill: "none", strokeWidth: "m", label: "Side chat", size: "s" },
      { id: "t1", type: "text", x: 80, y: 260, w: 260, text: "Free text that wraps when you resize the box. Double-click to edit.", color: "white", size: "s", weight: "normal", align: "start" },
      { id: "a1", type: "arrow", from: { shape: "r1" }, to: { shape: "e1" }, bend: 0, label: "asks", color: "white", strokeWidth: "s", head: "end" },
      { id: "a2", type: "arrow", from: { shape: "e1" }, to: { x: 720, y: 300 }, bend: 40, label: "", color: "orange", strokeWidth: "s", head: "end" },
      {
        id: "m1",
        type: "markdown",
        x: 80,
        y: 380,
        w: 380,
        h: 260,
        text: "## Artifact\n\nA markdown box styled like the **prompt box**.\n\n- Double-click to interact\n- `Esc` or click outside to leave\n\n> Scrolling inside does not move the canvas.\n",
      },
      { id: "x1", type: "terminal", x: 520, y: 380, w: 520, h: 300, title: "zsh" },
    ],
  };
}
