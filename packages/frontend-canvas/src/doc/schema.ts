import { type Static, s } from "jsonv-ts";

// The Canvas Document, version 1 (plan `docs/plans/canvas-frontend.md`, section 4): the board's JSON file,
// `frontend/canvas.json` in the Session Directory. Array order is z-order (last = on top). Positions and sizes
// are canvas px. Objects may carry fields this version does not know: they are kept as they are.

export const COLORS = [
   "white",
   "grey",
   "violet",
   "blue",
   "lightblue",
   "green",
   "yellow",
   "orange",
   "red",
   "pink",
] as const;

const num = s.number();
const point = s.object({ x: num, y: num });
const box = s.object({ x: num, y: num, w: s.number({ minimum: 0 }), h: s.number({ minimum: 0 }) });

/** How an element looks. Every field is optional: the View fills in its defaults. */
const style = s.object({
   color: s.string({ enum: COLORS }).optional(),
   fill: s.string({ enum: ["none", "semi", "solid"] }).optional(),
   strokeWidth: s.string({ enum: ["s", "m", "l", "xl"] }).optional(),
   /** Label size of a shape. */
   size: s.string({ enum: ["s", "m", "l", "xl"] }).optional(),
});

/** Fields every element has. `createdBy`: `"user"` or the id of the Thread that made it. */
const base = {
   id: s.string({ minLength: 1 }),
   x: num,
   y: num,
   w: s.number({ minimum: 0 }),
   h: s.number({ minimum: 0 }),
   style,
   /** ms epoch. */
   createdAt: num,
   createdBy: s.string({ minLength: 1 }),
   /** The size the View last measured (e.g. a text's real height), so the Agent sees it. */
   measured: s.object({ w: num, h: num }).optional(),
   /**
    * The Groups the element is in, innermost first (the last is the outermost). Flat: no container
    * element, z-order stays the array order. Absent: in no Group (older documents).
    */
   groups: s.array(s.string({ minLength: 1 })).optional(),
   /**
    * The frame element the element is in. Absent: in no frame (older documents). An id that names
    * no frame is read as absent. Frames nest: a frame can have one too (ADR 0044). A `frameId` in a
    * cycle (A in B, B in A) is read as absent.
    */
   frameId: s.string({ minLength: 1 }).optional(),
} as const;

/**
 * A piece of an element's text with its own marks (ADR 0048). `size`: a `FONT` preset, absent = the
 * element's own size. Only `true` marks are written.
 */
const run = s.object({
   text: s.string({ minLength: 1 }),
   bold: s.boolean().optional(),
   italic: s.boolean().optional(),
   underline: s.boolean().optional(),
   strike: s.boolean().optional(),
   size: s.string({ enum: ["s", "m", "l", "xl"] }).optional(),
});
/**
 * `runs` cut the element's text field (`text` or `label`) into styled pieces. They count only when
 * their texts joined equal that field (`runsOf`, `doc/runs.ts`).
 */
const runs = s.array(run).optional();

/** Where an arrow end or a pin is: bound to an element (follows it) or at a point. */
const elementRef = s.object({ element: s.string({ minLength: 1 }) });
const arrowEnd = s.anyOf([elementRef, point]);

/** Where a shape's label sits in its box, across and down. Absent: `middle`, `middle`. */
export const VALIGNS = ["top", "middle", "bottom"] as const;
export type VAlign = (typeof VALIGNS)[number];
/** The 9 spots of a shape's box an icon can sit at. */
export const ICON_ANCHORS = [
   "top-left",
   "top",
   "top-right",
   "left",
   "center",
   "right",
   "bottom-left",
   "bottom",
   "bottom-right",
] as const;
export type IconAnchor = (typeof ICON_ANCHORS)[number];
/** Where a shape's icon sits at its anchor: in the box, centered on its edge, or outside it. */
export const ICON_PLACES = ["inside", "edge", "outside"] as const;
export type IconPlace = (typeof ICON_PLACES)[number];
/** What an icon is drawn on: nothing (the bare glyph), a circle or a rounded square. */
export const ICON_SHAPES = ["none", "circle", "square"] as const;
export type IconShape = (typeof ICON_SHAPES)[number];
const fillEnum = s.string({ enum: ["none", "semi", "solid"] });
/**
 * A rect's or ellipse's label place (`align` across, `valign` down; absent: centered) and its icon:
 * a Lucide `icon` name (absent: none) at `iconAt` (absent: top-left), `iconPlace` (absent: inside),
 * on `iconShape` (absent: none) filled by `iconFill` (absent: none; only with a shape). The icon
 * takes the shape's color, size and stroke. An icon inside at the label's spot sits in the label's line.
 */
const shapeFields = {
   label: s.string(),
   runs,
   align: s.string({ enum: ["start", "middle", "end"] }).optional(),
   valign: s.string({ enum: VALIGNS }).optional(),
   icon: s.string({ minLength: 1 }).optional(),
   iconAt: s.string({ enum: ICON_ANCHORS }).optional(),
   iconPlace: s.string({ enum: ICON_PLACES }).optional(),
   iconShape: s.string({ enum: ICON_SHAPES }).optional(),
   iconFill: fillEnum.optional(),
};
const rect = s.object({ ...base, type: s.literal("rect"), ...shapeFields });
const ellipse = s.object({ ...base, type: s.literal("ellipse"), ...shapeFields });
/** `h` is the last known height: text grows with its content (see `measured`). */
const text = s.object({
   ...base,
   type: s.literal("text"),
   text: s.string(),
   runs,
   fontSize: s.number({ exclusiveMinimum: 0 }),
   weight: s.string({ enum: ["normal", "bold"] }),
   align: s.string({ enum: ["start", "middle", "end"] }),
});
/** How an arrow's line runs between its ends. */
export const ARROW_ROUTES = ["line", "step"] as const;
export type ArrowRoute = (typeof ARROW_ROUTES)[number];
/** `x`, `y`, `w`, `h`: the bounds the View last drew; the ends say where the arrow is. */
const arrow = s.object({
   ...base,
   type: s.literal("arrow"),
   from: arrowEnd,
   to: arrowEnd,
   /**
    * `line` (default, absent in older boards): straight, or curved when `bend` is set. `step`:
    * horizontal and vertical segments with round corners (see `geometry.ts`).
    */
   route: s.string({ enum: ARROW_ROUTES }).optional(),
   /**
    * Line: offset of the curve's middle from the straight line, in px (0 = straight). Step: offset of
    * the middle segment from halfway between the ends, in px (0 = halfway).
    */
   bend: num,
   heads: s.string({ enum: ["none", "start", "end", "both"] }),
   label: s.string(),
   runs,
});
/** How a note or html element is drawn: on a card (default) or with no background of its own. */
export const FRAMES = ["card", "none"] as const;
const frame = s.string({ enum: FRAMES }).optional();
/** A Markdown artifact: `path` relative to the Session's `panels/` folder. */
const note = s.object({
   ...base,
   type: s.literal("note"),
   path: s.string({ minLength: 1 }),
   frame,
});
/**
 * An HTML file in the Session's `panels/` folder (`path` relative to it), shown in a sandboxed frame
 * like render_ui `Html`. `fit`: `none` (default) keeps `w`×`h`; `height` grows `h` to the content.
 */
const html = s.object({
   ...base,
   type: s.literal("html"),
   path: s.string({ minLength: 1 }),
   frame,
   fit: s.string({ enum: ["none", "height"] }).optional(),
});
/**
 * One of the Session's Terminal tabs. Tabs live while the app runs; `terminalId` 0 (`NO_TERMINAL`)
 * is none: a copy, or a tab of an earlier run of the app. The element then offers a new shell.
 */
const terminal = s.object({ ...base, type: s.literal("terminal"), terminalId: s.integer() });
/** The `terminalId` of a terminal element with no Terminal tab (tab ids start at 1). */
export const NO_TERMINAL = 0;
/** `path` relative to `frontend/`. `crop` is reserved: always null in v1. */
const image = s.object({
   ...base,
   type: s.literal("image"),
   path: s.string({ minLength: 1 }),
   naturalW: s.number({ minimum: 0 }),
   naturalH: s.number({ minimum: 0 }),
   crop: s.literal(null),
});
/** `path` relative to `frontend/`; `size` in bytes. */
const file = s.object({
   ...base,
   type: s.literal("file"),
   path: s.string({ minLength: 1 }),
   name: s.string(),
   size: s.number({ minimum: 0 }),
   mime: s.string(),
});
/** How a link element shows: a card with the page's preview, or a one-line chip. */
export const LINK_DISPLAYS = ["card", "link"] as const;
/**
 * What the page said when it was last read (`FrontendLinkPreview`), kept so the card shows offline.
 * `image`: the preview image's web URL; `imagePath`: its copy in the Session (relative to
 * `frontend/`), shown first. `error`: why the page could not be read (the card then looks like a
 * link). `fetchedAt`: ms epoch.
 */
const linkPreview = s.object({
   title: s.string().optional(),
   description: s.string().optional(),
   siteName: s.string().optional(),
   image: s.string().optional(),
   imagePath: s.string({ minLength: 1 }).optional(),
   favicon: s.string().optional(),
   error: s.string().optional(),
   fetchedAt: num,
});
/** A link chip's icon besides auto (absent): the page's icon, none, or any other text: a Lucide name. */
export const LINK_ICON_FAVICON = "favicon";
export const LINK_ICON_NONE = "none";
/**
 * A web page (http or https). No `preview` yet: it is being read (or never was). `label`: the
 * chip's text (absent: the short URL). `icon`: the chip's icon, `favicon`, `none` or a Lucide name
 * (absent or a name Lucide does not have: the page's icon, else the link icon). A card ignores both
 * but keeps them for when it shows as a chip again.
 */
const link = s.object({
   ...base,
   type: s.literal("link"),
   url: s.string({ minLength: 1 }),
   display: s.string({ enum: LINK_DISPLAYS }),
   preview: linkPreview.optional(),
   label: s.string().optional(),
   icon: s.string({ minLength: 1 }).optional(),
});
/** Where a label sits next to its element's box (`center`: over it). */
export const LABEL_AT = ["left", "right", "top", "bottom", "center"] as const;
export type LabelAt = (typeof LABEL_AT)[number];
const labelAt = s.string({ enum: LABEL_AT }).optional();
/** Which way a brace's tip points. */
export const FACINGS = ["left", "right", "up", "down"] as const;
export type Facing = (typeof FACINGS)[number];
/**
 * A curly brace in its box: two halves meet in a tip in the middle of the `facing` side. `labelAt`
 * absent: the label sits on the tip's side.
 */
const brace = s.object({
   ...base,
   type: s.literal("brace"),
   facing: s.string({ enum: FACINGS }),
   label: s.string(),
   runs,
   labelAt,
});
/**
 * A Lucide icon by its kebab-case `name`, drawn in its (square) box. `labelAt` absent: `bottom`.
 * `shape` absent: `none` (the bare glyph); on a circle or square, `style.fill` fills it.
 */
const icon = s.object({
   ...base,
   type: s.literal("icon"),
   name: s.string({ minLength: 1 }),
   label: s.string(),
   runs,
   labelAt,
   shape: s.string({ enum: ICON_SHAPES }).optional(),
});
/**
 * A named area that holds other elements (those whose `frameId` is its id): they move with it and
 * are clipped to it. The user's Delete removes them with it; a `delete` op keeps them, in no frame.
 * Drawn behind every other element. `collapsed`: shown as a
 * small card (`collapsedSize`) that opens the frame over the board; `w`×`h` stay its open size.
 */
const frameElement = s.object({
   ...base,
   type: s.literal("frame"),
   name: s.string(),
   collapsed: s.boolean().optional(),
});
/**
 * A Task (ADR 0028) on the board (ADR 0041). The board keeps only the box and the task's id: title,
 * status and the rest come from the live task list. A task that is gone shows as deleted.
 */
const task = s.object({
   ...base,
   type: s.literal("task"),
   taskId: s.string({ pattern: "^t[0-9]+$" }),
});
/** What a diff element shows (`DIFF_SCOPES`). */
export const DIFF_SCOPES = ["uncommitted", "all", "commit"] as const;
export type DiffScopeKind = (typeof DIFF_SCOPES)[number];
/**
 * The Workspace's changes, as the chat's diff panel shows them, live: `uncommitted` (the working
 * tree against HEAD), `all` (all changes of the Workspace) or `commit` (the commit `sha`; `title`:
 * its short sha and subject when picked, shown while the commit list loads or once it is gone).
 */
const diff = s.object({
   ...base,
   type: s.literal("diff"),
   scope: s.string({ enum: DIFF_SCOPES }),
   sha: s.string({ pattern: "^[0-9a-f]{4,64}$" }).optional(),
   title: s.string().optional(),
});
/** Where a pin or a comment is: on an element (follows it), a point or an area. */
const anchor = s.anyOf([elementRef, point, s.object({ area: box })]);
/** A side chat's place on the board. */
const pin = s.object({
   ...base,
   type: s.literal("pin"),
   threadId: s.string({ minLength: 1 }),
   anchor,
   title: s.string(),
});
/** One message of a comment. `at`, `edited`: ms epoch. */
const commentMessage = s.object({
   id: s.string({ minLength: 1 }),
   text: s.string({ minLength: 1 }),
   at: num,
   edited: num.optional(),
});
/**
 * A thread of plain-text notes by the user on the board (no Agent, no Thread). Placed like a pin:
 * `x`, `y`, `w`, `h` are its marker's box, kept at its last spot. On an element whose id is gone it
 * is detached (computed, not stored): it stays at its last spot. The Agent reads comments, never
 * writes them.
 */
const comment = s.object({
   ...base,
   type: s.literal("comment"),
   anchor,
   messages: s.array(commentMessage, { minItems: 1 }),
   resolved: s.boolean(),
});

/** The schema of each element type. */
export const ELEMENT_SCHEMAS = {
   rect,
   ellipse,
   text,
   arrow,
   note,
   html,
   terminal,
   image,
   file,
   link,
   brace,
   icon,
   frame: frameElement,
   task,
   pin,
   comment,
   diff,
};

/** A schema's static type without the `[x: string]: unknown` of open objects, so unions narrow. */
type Known<T> = T extends readonly (infer U)[]
   ? Known<U>[]
   : T extends object
     ? { [K in keyof T as string extends K ? never : K]: Known<T[K]> }
     : T;

/** What an element of a type this build does not know must have: the box fields and a type. */
export const unknownElementSchema = s.object({
   id: base.id,
   type: s.string({ minLength: 1 }),
   x: num,
   y: num,
   w: base.w,
   h: base.h,
});

export type ElementType = keyof typeof ELEMENT_SCHEMAS;
export type ArrowEnd = Known<Static<typeof arrowEnd>>;
export type PinAnchor = Known<Static<typeof pin>["anchor"]>;
export type CanvasElement = {
   [K in ElementType]: Known<Static<(typeof ELEMENT_SCHEMAS)[K]>>;
}[ElementType];
export type ArrowElement = Extract<CanvasElement, { type: "arrow" }>;
export type LinkElement = Extract<CanvasElement, { type: "link" }>;
export type FrameElement = Extract<CanvasElement, { type: "frame" }>;
export type TaskElement = Extract<CanvasElement, { type: "task" }>;
export type DiffElement = Extract<CanvasElement, { type: "diff" }>;
export type CommentElement = Extract<CanvasElement, { type: "comment" }>;
export type CommentMessage = CommentElement["messages"][number];
export type LinkPreviewData = NonNullable<LinkElement["preview"]>;
export type LinkDisplay = LinkElement["display"];
export type Run = Known<Static<typeof run>>;
export type CanvasDoc = { version: 1; elements: CanvasElement[] };

/** The top level, checked before the elements (each by its own type, for clear errors). */
export const docSchema = s.object({ version: s.literal(1), elements: s.array(s.object({})) });

/**
 * An element of a type this build does not know (a newer build wrote it). Parse keeps it with all
 * its fields; only `id`, `type`, `x`, `y`, `w`, `h` are checked. The View draws a placeholder, and
 * it can be moved, resized and deleted, nothing else. `CanvasDoc.elements` is typed as
 * `CanvasElement[]` and may hold one at runtime: code that reads a type-specific field narrows by
 * `type` (an unknown type never matches), and code that must treat it apart uses this check.
 * It may lack `style`, `createdAt` and `createdBy`.
 */
export const isUnknownElement = (e: { type: string }) => !Object.hasOwn(ELEMENT_SCHEMAS, e.type);
export const isArrow = (e: CanvasElement): e is ArrowElement => e.type === "arrow";
export const isBound = (end: ArrowEnd | PinAnchor): end is { element: string } => "element" in end;

/** The width of a collapsed frame's card, in canvas px. */
export const COLLAPSED_W = 240;

/** The size of a collapsed frame's card: a fixed width, the open frame's ratio (within limits). */
export function collapsedSize(f: { w: number; h: number }): { w: number; h: number } {
   const ratio = f.w > 0 ? f.h / f.w : 0.75;
   return { w: COLLAPSED_W, h: Math.round(Math.min(240, Math.max(96, COLLAPSED_W * ratio))) };
}

/**
 * Size limits of a task card, px. minH 48: title + meta line (the Graph view's condensed card, 42 px of
 * content). maxH 64: the excerpt is shown too (60 px of content), so a taller card shows nothing more.
 */
export const TASK_CARD_LIMITS = { minW: 160, maxW: 400, minH: 48, maxH: 64 };

/** `w`, `h` held to `TASK_CARD_LIMITS`. */
export const clampTaskSize = (w: number, h: number): [number, number] => {
   const L = TASK_CARD_LIMITS;
   return [Math.min(L.maxW, Math.max(L.minW, w)), Math.min(L.maxH, Math.max(L.minH, h))];
};

/**
 * The size an element (not a text) is drawn at: `w`×`h`. A task card saved bigger or smaller than
 * `TASK_CARD_LIMITS` is drawn within them (the document keeps its size).
 */
export function drawnSize(e: CanvasElement): { w: number; h: number } {
   if (e.type !== "task") return { w: e.w, h: e.h };
   const [w, h] = clampTaskSize(e.w, e.h);
   return { w, h };
}

/**
 * An element's box: its measured size when the View reported one; a collapsed frame's card; a task
 * card's drawn size. (A collapsed frame's members still have their own boxes: `frames.ts` says which
 * are shown.)
 */
export function boxOf(e: CanvasElement): { x: number; y: number; w: number; h: number } {
   if (e.type === "frame" && e.collapsed) return { x: e.x, y: e.y, ...collapsedSize(e) };
   if (e.type === "task") return { x: e.x, y: e.y, ...drawnSize(e) };
   return { x: e.x, y: e.y, w: e.measured?.w ?? e.w, h: e.measured?.h ?? e.h };
}

export function centerOf(e: CanvasElement): { x: number; y: number } {
   const b = boxOf(e);
   return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
}
