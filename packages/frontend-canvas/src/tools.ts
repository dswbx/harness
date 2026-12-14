import { type Static, s } from "jsonv-ts";
import { ALIGN_TO, AXES } from "./doc/arrange";
import {
   ARROW_ROUTES,
   COLORS,
   DIFF_SCOPES,
   FACINGS,
   FRAMES,
   ICON_ANCHORS,
   ICON_PLACES,
   ICON_SHAPES,
   LABEL_AT,
   VALIGNS,
} from "./doc/schema";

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
/** A piece of a text or label with its own marks (ADR 0048). */
const run = () =>
   s.strictObject({
      text: s.string({ minLength: 1 }),
      bold: s.boolean().optional(),
      italic: s.boolean().optional(),
      underline: s.boolean().optional(),
      strike: s.boolean().optional(),
      size: s.string({ enum: ["s", "m", "l", "xl"] }).optional(),
   });
const end = s.anyOf([s.strictObject({ element: id() }), s.strictObject({ x: num(), y: num() })]);

/** Fields an op sets on an element; which ones apply depends on its type. */
const fields = {
   x: num().optional(),
   y: num().optional(),
   w: size().optional(),
   h: size().optional(),
   label: s.string().optional(),
   text: s.string().optional(),
   /** Styled pieces of `text` or `label` (text, rect, ellipse, arrow, brace, icon): their texts joined are it. */
   runs: s.array(run(), { minItems: 1 }).optional(),
   fontSize: s.number({ exclusiveMinimum: 0 }).optional(),
   weight: s.string({ enum: ["normal", "bold"] }).optional(),
   align: s.string({ enum: ["start", "middle", "end"] }).optional(),
   bend: num().optional(),
   route: s.string({ enum: ARROW_ROUTES }).optional(),
   heads: s.string({ enum: ["none", "start", "end", "both"] }).optional(),
   style: style.optional(),
   frame: s.string({ enum: FRAMES }).optional(),
   fit: s.string({ enum: ["none", "height"] }).optional(),
   /** A brace: where its tip points. */
   facing: s.string({ enum: FACINGS }).optional(),
   /** A brace's or icon's label: its place next to the box. */
   labelAt: s.string({ enum: LABEL_AT }).optional(),
   /** An icon: its Lucide name (kebab-case). A frame: its title. */
   name: s.string({ minLength: 1 }).optional(),
   /** A frame: shown as a small card, its members hidden. */
   collapsed: s.boolean().optional(),
   /** The frame an element is in (id or ref); "" or null: in none. */
   frameId: s.anyOf([s.string(), s.literal(null)]).optional(),
   /**
    * A link chip's icon: favicon (the page's icon), none, or a Lucide name. A rect's or ellipse's
    * icon: a Lucide name; null or none removes it.
    */
   icon: s.anyOf([s.string({ minLength: 1 }), s.literal(null)]).optional(),
   /** A rect's or ellipse's label, down its box (`align` across). */
   valign: s.string({ enum: VALIGNS }).optional(),
   /** A rect's or ellipse's icon: its spot, placement, shape and fill. */
   iconAt: s.string({ enum: ICON_ANCHORS }).optional(),
   iconPlace: s.string({ enum: ICON_PLACES }).optional(),
   iconShape: s.string({ enum: ICON_SHAPES }).optional(),
   iconFill: s.string({ enum: ["none", "semi", "solid"] }).optional(),
   /** An icon element: what its glyph is drawn on. */
   shape: s.string({ enum: ICON_SHAPES }).optional(),
   /** A diff: what it shows; `sha`: the commit of the `commit` scope. */
   scope: s.string({ enum: DIFF_SCOPES }).optional(),
   sha: s.string({ pattern: "^[0-9a-f]{4,64}$" }).optional(),
   /** A note's Markdown or an html element's HTML: written to its file. */
   markdown: s.string().optional(),
   html: s.string().optional(),
};

/** The schema of each op of `canvas_edit`, by its `op`. */
export const EDIT_OPS = {
   create: s.strictObject({
      op: s.literal("create"),
      type: s.string({
         enum: [
            "rect",
            "ellipse",
            "text",
            "arrow",
            "note",
            "html",
            "brace",
            "icon",
            "link",
            "image",
            "file",
            "frame",
            "task",
            "diff",
         ],
      }),
      ref: id().optional(),
      ...fields,
      /** A link: its web page (http or https). */
      url: s.string({ minLength: 1 }).optional(),
      /** A link: a card (default) or a one-line chip. */
      display: s.string({ enum: ["card", "link"] }).optional(),
      /** An image or file: the file to copy into the board (absolute, or relative to the Workspace). */
      source: s.string({ minLength: 1 }).optional(),
      /** A task card: the id of an existing Task (`t12`). */
      taskId: s.string({ pattern: "^t[0-9]+$" }).optional(),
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
   align: s.strictObject({
      op: s.literal("align"),
      ids: ids(),
      to: s.string({ enum: ALIGN_TO }),
   }),
   distribute: s.strictObject({
      op: s.literal("distribute"),
      ids: ids(),
      axis: s.string({ enum: AXES }),
   }),
   group: s.strictObject({ op: s.literal("group"), ids: ids(), ref: id().optional() }),
   ungroup: s.strictObject({ op: s.literal("ungroup"), group: id() }),
};

/** A subcanvas (a collapsed frame's id): the call works inside it, in its local coordinates. */
const inside = () =>
   s.string({
      minLength: 1,
      description:
         "A subcanvas: the id of a collapsed frame. The call works inside it, in its local canvas px (0, 0 is the frame's top-left corner)",
   });

export const getSchema = s.strictObject({
   in: inside().optional(),
   ids: ids().optional(),
   area: area.optional(),
   query: s.string({ minLength: 1 }).optional(),
   content: s.boolean().optional(),
});
export const editSchema = s.strictObject({
   in: inside().optional(),
   ops: s.array(s.anyOf(Object.values(EDIT_OPS)), { minItems: 1, maxItems: 200 }),
});
export const viewSchema = s.strictObject({
   in: inside().optional(),
   ids: ids().optional(),
   area: area.optional(),
});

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
         "A frame has `name` and `members` (how many elements, not frames, are directly in it); an element in a frame has `frameId`, and so does a frame in a frame. " +
         "A collapsed frame is a subcanvas: `collapsed: true`, `subcanvas: true` and `card` (the size of its card on the board). Its members are in a space of their own, not on the board: they are not in this answer (an id of one is in `missing`, and `inSubcanvas` gives its subcanvas by id). " +
         "`in`: a subcanvas's id: read its members instead, in its local canvas px (0, 0 is the frame's top-left corner); `ids`, `area` and `query` apply inside it, and the answer has `subcanvas` {id, name}. " +
         "A task card has `taskId` and the Task's `title`, `status` and `waitsOn` (open Tasks it waits on); `deps` [{from, to, kind}] lists the dependency lines between the returned cards (card ids; `to` waits on `from`; kind blocks or follow_up). " +
         "A link to a Linear issue has `linear` {key, title, state} (title and state when the issue is cached; the user's Linear connection is used, no network wait); `linearLinks` [{from, to, kind}] lists the lines between the returned Linear links (element ids; kind sub_issue: `from` is the parent, blocks: `from` blocks `to`). " +
         "Images and files the user dropped on the board have `absPath`: the copied file, read it there. " +
         "A note's Markdown and an html element's HTML are files: `path` (in panels_dir) and `absPath`; read and change them with your file tools. `content: true` also gives each note's and html element's text as `content` (cut when long). An html element whose scripts failed has `errors`. A terminal is one of the user's shells (`terminalId`); its output is not given.",
      schema: getSchema,
      replies: true,
   },
   {
      name: CANVAS_EDIT,
      description:
         "Change the board: a list of ops, applied in order as one change (all or none). The user can undo it. " +
         'create: {"op": "create", "type": "rect"|"ellipse"|"text"|"arrow"|"note"|"html"|"brace"|"icon"|"link"|"image"|"file"|"frame"|"task"|"diff", "ref"?: a name for later ops in this call, ...fields}. ' +
         "rect and ellipse: x, y, w (default 160), h (default 110), label, align (start|middle|end) and valign (top|middle|bottom): where the label sits (default centered); icon (a Lucide name; null or none removes it) at iconAt (" +
         ICON_ANCHORS.join("|") +
         "; default top-left), iconPlace (inside, default; edge: centered on the border, a badge; outside), iconShape (none, default; circle; square) and iconFill (none|semi|solid; needs a shape). The icon takes the shape's color, size and stroke; inside at the label's spot it sits in the label's line (center: above it). text: x, y, text, fontSize (default 22), weight, align, w (0 or none: auto width; else it wraps). arrow: from, to, label, route (line, default: straight, or curved by bend; step: horizontal and vertical segments with round corners, for flows and trees), bend (line: px off the straight line; step: px the middle segment sits off halfway), heads (default end). " +
         "note: x, y, w (default 320), h (default 220), markdown (its first text; a new file in panels_dir is made for it, the answer gives its path in `files`). " +
         "html: x, y, w (default 400), h (default 300), html (a new .html file, as for a note), fit (none: fixed size, default, the page is the element's size, so height: 100vh fills it; height: h follows the content). It runs in a sandboxed frame like render_ui Html: inline scripts and styles only, no network; window.harness reads and patches the Session State and sends messages. " +
         "Note and html: frame card (default) or none (no background: the board shows through; for a label, badge or diagram that should look drawn on the board). " +
         "brace: x, y, w (default 28), h (default 140), facing (left|right|up|down: where the tip points; default from the box: taller than wide right, else down), label, labelAt (left|right|top|bottom|center; default: the tip's side). " +
         "icon: x, y, name (a Lucide icon name in kebab-case, e.g. database; an unknown name fails), w (default 48; h is the same: icons are square), label, labelAt (default bottom), shape (none, default: the bare glyph; circle; square) with style fill (none|semi|solid; solid: full color, glyph in the ground). Icons and braces take style color and strokeWidth; the label is auto width, outside the box. " +
         "link: x, y, url (http or https only), display (card, default, or link: a chip), w, h; the board reads the page's title, description and image like a pasted link. A chip also takes label (its text; empty or none: the short URL) and icon (favicon, none, or a Lucide name; none set: the page's icon); a card keeps them for when it shows as a chip. Links take label and icon in update too. " +
         "image, file: x, y, source (a path: absolute or relative to the Workspace; its real path must be inside the Workspace or the Session Directory, else the op fails), w, h. The file is copied into the board (the original is never used or changed). image: PNG, JPEG, GIF or WebP, shown at its size (at most 480 wide, ratio kept; give w or h to resize, the other follows); a file of another type fails, make it a `file`. file: a card with name and size. Pins and terminals are the user's: you cannot create them. " +
         'frame: x, y, w (default 480), h (default 320), name (default Frame), collapsed (a subcanvas, see below); elements and frames wholly inside a new or resized frame join it. Any element but a pin takes frameId (an open frame\'s id or ref; "" or null: in none); a frame can be in a frame, but not in itself or a frame inside it. Without frameId, a new or moved element (a frame too) joins the deepest open frame its center lands in. ' +
         'A collapsed frame is a subcanvas: a space of its own, its members hidden from the board. To change them, give `in`: the subcanvas\'s id ({"in": id, "ops": [...]}). Then x, y and arrow points are local canvas px (0, 0 is the frame\'s top-left corner), new elements go in it, or in the deepest frame in it at their center (frames too: a subcanvas holds frames, but not a subcanvas), and ops reach only its members (frames in it and their members too) and the refs of this call. Without `in`, ops cannot reach its members. ' +
         "update collapsed: false on a subcanvas turns it back into a frame around its members (they move inside it, like the user's Turn back into frame); collapsed: true turns a frame into a subcanvas (not a frame inside a subcanvas, nor one that holds a subcanvas). " +
         "task: x, y, taskId (an existing Task, e.g. t12; make it first with task_add), w (default 240, 160 to 400), h (default 64, 48 to 64; clamped): a card that shows the live Task. One card per Task: when it has one, no second is made and the answer gives that card in `existing`. Task cards take only x, y, w, h in update. Lines between task cards are drawn from the Tasks' deps: change them with task_update, never with arrows. " +
         "diff: x, y, w (default 560), h (default 480), scope (uncommitted, default: the working tree against HEAD; all: all changes of the Workspace; commit: the commit sha, give sha): the Workspace's changes, live, as the diff panel shows them. Under 80 high it shows only a summary line. Diffs take scope, sha, x, y, w, h in update. " +
         'runs (text, rect, ellipse, arrow, brace, icon; create and update): styles parts of the text or label, [{"text", bold?, italic?, underline?, strike?, size? (s|m|l|xl)}]; their texts joined are the text (give runs alone and it is set from them; a differing text fails). Setting only the text drops the runs. ' +
         "Pick the simplest: a shape, text or arrow for plain diagrams and labels; a note for prose and lists; html only for what those cannot draw (charts, tables, rich layout, interactive parts). In html use the theme variables (var(--foreground), var(--muted-foreground), var(--border)) and the board's colors var(--cv-blue) and the like (" +
         COLORS.map((c) => `--cv-${c}`).join(", ") +
         "), so it fits light and dark mode. " +
         "update: set markdown (a note) or html (an html element) to replace the file's text; or change it with your file tools. Notes, html elements, terminals and images take x, y, w, h in update (keep an image's naturalW:naturalH ratio unless asked). A frame takes name, collapsed, frameId, x, y, w, h in update: its members stay put, and membership follows the new box (move carries them). " +
         'An arrow end is {"element": id or ref} (follows that element) or {"x", "y"}. ' +
         'update: {"op": "update", "id", "set": {fields}} (style merges; to move an arrow use move). move: {"op": "move", "ids", "dx", "dy"} (by an offset; a frame carries its members, frames in it too). ' +
         'connect: {"op": "connect", "id": arrow, "from"?, "to"?}. delete: {"op": "delete", "ids"} (deleting a frame keeps its members: they go to its parent frame, or to none). reorder: {"op": "reorder", "ids", "to": "front"|"back"|index}. ' +
         'align: {"op": "align", "ids", "to": left|center|right|top|middle|bottom}: lines up their edges or centers on the box around them (one element in a frame: on the frame, inside its padding). distribute: {"op": "distribute", "ids" (3 or more), "axis": x|y}: the first and last stay, the gaps between the others become equal. Both move a Group as one when it is fully in ids, skip arrows bound to an element (they follow it) and pins. ' +
         'group: {"op": "group", "ids" (2 or more), "ref"?}: makes them one Group (the user selects, moves, resizes and copies it as one; nests inside other Groups); the answer gives its id in `groups`. ungroup: {"op": "ungroup", "group": id or ref} dissolves it (nested Groups stay). Elements have `groups` (ids, innermost first). ' +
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
         "See part of the board as a PNG image, as the user sees it (task cards and their dependency lines too). Only when the look matters (layout, overlaps, colors): canvas_get is cheaper. " +
         "`area` {x, y, w, h} in canvas px, or `ids` (those elements with a margin); none: the whole board. " +
         "Members of a subcanvas (a collapsed frame) are not on the board: its card is drawn. `in`: a subcanvas's id: see inside it instead, `area` in its local canvas px (0, 0 is the frame's top-left corner).",
      schema: viewSchema,
      replies: true,
   },
];
