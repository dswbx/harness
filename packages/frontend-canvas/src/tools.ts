import { type Static, s } from "jsonv-ts";
import { COLORS } from "./doc/schema";

// Frontend Tools of the canvas Frontend, serialized into manifest.json by `bun run gen-manifests`. All
// reply: the `Request` component answers them through the Session's `CanvasStore` (`agent/`).

export const CANVAS_GET = "canvas_get";
export const CANVAS_EDIT = "canvas_edit";
export const CANVAS_VIEW = "canvas_view";

// Fresh schemas per use: `.optional()` changes the schema it is called on.
const num = () => s.number();
const size = () => s.number({ minimum: 0 });
const id = () => s.string({ minLength: 1 });
const ids = () => s.array(id(), { minItems: 1 });
const area = s.strictObject(
   {
      x: num(),
      y: num(),
      w: s.number({ exclusiveMinimum: 0 }),
      h: s.number({ exclusiveMinimum: 0 }),
   },
   { description: "A box in canvas px" },
);
const style = s.strictObject({
   color: s.string({ enum: COLORS }).optional(),
   fill: s.string({ enum: ["none", "semi", "solid"] }).optional(),
   strokeWidth: s.string({ enum: ["s", "m", "l", "xl"] }).optional(),
   size: s.string({ enum: ["s", "m", "l", "xl"] }).optional(),
});
/** An arrow end: bound to an element (an id, or a `ref` made earlier in the same call) or at a point. */
const end = s.anyOf([s.strictObject({ element: id() }), s.strictObject({ x: num(), y: num() })]);

/** Fields an op sets on an element; which ones apply depends on its type. */
const fields = {
   x: num().optional(),
   y: num().optional(),
   w: size().optional(),
   h: size().optional(),
   label: s.string().optional(),
   text: s.string().optional(),
   fontSize: s.number({ exclusiveMinimum: 0 }).optional(),
   weight: s.string({ enum: ["normal", "bold"] }).optional(),
   align: s.string({ enum: ["start", "middle", "end"] }).optional(),
   bend: num().optional(),
   heads: s.string({ enum: ["none", "start", "end", "both"] }).optional(),
   style: style.optional(),
};

/** The schema of each op of `canvas_edit`, by its `op`. */
export const EDIT_OPS = {
   create: s.strictObject({
      op: s.literal("create"),
      type: s.string({ enum: ["rect", "ellipse", "text", "arrow", "note"] }),
      ref: id().optional(),
      ...fields,
      /** A note's first Markdown (its file is made with it). */
      markdown: s.string().optional(),
      from: end.optional(),
      to: end.optional(),
      index: s.integer({ minimum: 0 }).optional(),
   }),
   update: s.strictObject({ op: s.literal("update"), id: id(), set: s.strictObject(fields) }),
   move: s.strictObject({ op: s.literal("move"), ids: ids(), dx: num(), dy: num() }),
   connect: s.strictObject({
      op: s.literal("connect"),
      id: id(),
      from: end.optional(),
      to: end.optional(),
   }),
   delete: s.strictObject({ op: s.literal("delete"), ids: ids() }),
   reorder: s.strictObject({
      op: s.literal("reorder"),
      ids: ids(),
      to: s.anyOf([s.string({ enum: ["front", "back"] }), s.integer({ minimum: 0 })]),
   }),
};

export const getSchema = s.strictObject({
   ids: ids().optional(),
   area: area.optional(),
   query: s.string({ minLength: 1 }).optional(),
});
export const editSchema = s.strictObject({
   ops: s.array(s.anyOf(Object.values(EDIT_OPS)), { minItems: 1, maxItems: 200 }),
});
export const viewSchema = s.strictObject({ ids: ids().optional(), area: area.optional() });

export type GetInput = Static<typeof getSchema>;
export type EditInput = Static<typeof editSchema>;
export type EditOp = EditInput["ops"][number];
export type ViewInput = Static<typeof viewSchema>;
export type Area = { x: number; y: number; w: number; h: number };

export const frontendTools: {
   name: string;
   description: string;
   schema: unknown;
   replies?: boolean;
   /** A replying tool that changes the board is a `write` (the Permission Policy's kind `frontend_tool`). */
   effect?: "read" | "write";
}[] = [
   {
      name: CANVAS_GET,
      description:
         "Read the board as JSON. No arguments: all elements (cut when the board is large; the result says so). " +
         "`ids`: these elements. `area` {x, y, w, h}: elements inside or touching it. `query`: elements whose text, label or title contains it (any case). Given filters all apply. " +
         "Each element has all its fields, `measured` (its size on screen, when known) and `arrows` (arrows bound to it: id, from, to). Pins are side chats: `threadId` is their Thread. " +
         "Images and files the user dropped on the board have `absPath`: the copied file, read it there. " +
         "A note's Markdown is a file: `path` (in panels_dir) and `absPath`; read and change it with your file tools. A terminal is one of the user's shells (`terminalId`); its output is not given.",
      schema: getSchema,
      replies: true,
   },
   {
      name: CANVAS_EDIT,
      description:
         "Change the board: a list of ops, applied in order as one change (all or none). The user can undo it. " +
         'create: {"op": "create", "type": "rect"|"ellipse"|"text"|"arrow"|"note", "ref"?: a name for later ops in this call, ...fields}. ' +
         "rect and ellipse: x, y, w (default 160), h (default 110), label. text: x, y, text, fontSize (default 22), weight, align, w (0 or none: auto width; else it wraps). arrow: from, to, label, bend (px off the straight line), heads (default end). " +
         "note: x, y, w (default 320), h (default 220), markdown (its first text; a new file in panels_dir is made for it, the answer gives its path; later, edit that file). Notes, terminals, images and files take x, y, w, h in update (keep an image's naturalW:naturalH ratio unless asked). " +
         'An arrow end is {"element": id or ref} (follows that element) or {"x", "y"}. ' +
         'update: {"op": "update", "id", "set": {fields}} (style merges; to move an arrow use move). move: {"op": "move", "ids", "dx", "dy"} (by an offset). ' +
         'connect: {"op": "connect", "id": arrow, "from"?, "to"?}. delete: {"op": "delete", "ids"}. reorder: {"op": "reorder", "ids", "to": "front"|"back"|index}. ' +
         'style: {"color": ' +
         COLORS.join("|") +
         ', "fill": none|semi|solid, "strokeWidth": s|m|l|xl, "size": s|m|l|xl (label size)}. Ids and refs go wherever an id goes. ' +
         "Returns the new ids (by ref) and a summary.",
      schema: editSchema,
      replies: true,
      effect: "write",
   },
   {
      name: CANVAS_VIEW,
      description:
         "See part of the board as a PNG image, as the user sees it. Only when the look matters (layout, overlaps, colors): canvas_get is cheaper. " +
         "`area` {x, y, w, h} in canvas px, or `ids` (those elements with a margin); none: the whole board.",
      schema: viewSchema,
      replies: true,
   },
];
