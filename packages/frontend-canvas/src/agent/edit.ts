import type { AddedFile } from "@harness/api";
import {
   type AlignTo,
   type Arrange,
   type Axis,
   arrangeOps,
   canArrange,
   movedIds,
} from "../doc/arrange";
import { countChanges, receiptLabel } from "../doc/changes";
import { defaultSize, fileElement, isImage } from "../doc/files";
import {
   ancestors,
   captureOps,
   collapseOps,
   descendants,
   expandOps,
   FRAME_SIZE,
   foldedMembers,
   framable,
   frameByPlace,
   frameIdOf,
   isFrame,
   isInside,
   makeFrame,
   placeCreates,
   refitOps,
   subcanvasDoc,
} from "../doc/frames";
import { arrowBounds, arrowGeo } from "../doc/geometry";
import { groupOps, membersOf, ungroupOps } from "../doc/groups";
import { type LiveLink, linkSize, makeLink, webUrl } from "../doc/link";
import { DEFAULT_STYLE, FONT, STROKE, styleOf } from "../doc/look";
import {
   BRACE_SIZE,
   DEFAULT_SIZE,
   DIFF_SIZE,
   HTML_SIZE,
   ICON_SIZE,
   makeBrace,
   makeIcon,
   NOTE_SIZE,
   newId,
   TASK_CARD_SIZE,
   TEXT_PAD,
} from "../doc/make";
import { applyOp, moved, type Op, OpError } from "../doc/ops";
import { linesHeight, normalizeRuns, plainOf, runsOf, textFieldOf } from "../doc/runs";
import {
   type ArrowEnd,
   type CanvasDoc,
   type CanvasElement,
   clampTaskSize,
   isUnknownElement,
   LINK_ICON_FAVICON,
   LINK_ICON_NONE,
   type Run,
} from "../doc/schema";
import { similarNames } from "../elements/iconLib";
import { newNotePath } from "../notes";
import { EDIT_OPS, type EditOp } from "../tools";
import { inSubcanvasHint, subcanvasError } from "./area";

/** A `canvas_edit` call that cannot apply: nothing changed. */
export class EditError extends Error {
   constructor(message: string) {
      super(message);
      this.name = "EditError";
   }
}

export type EditPlan = {
   /** The ops to apply as one change. */
   ops: Op[];
   /** New elements in order: their ref (when given) and id. */
   created: { ref?: string; id: string; type: string }[];
   /** New Groups in order: their ref (when given) and id. */
   groups: { ref?: string; id: string }[];
   /** Task card creates that made nothing: the task has a card already (one card per task). */
   existing: { ref?: string; id: string; taskId: string }[];
   /** What changed, e.g. "+2 elements, moved 1". */
   summary: string;
   /** Files of new notes and html elements to make (in `panels/`) before the ops apply. */
   files: { path: string; content: string }[];
   /** Files of existing notes and html elements to write (`set.markdown`, `set.html`). */
   writes: { path: string; content: string }[];
};

/** A rect's or ellipse's label place and icon (schema `shapeFields`). */
const SHAPE_ICON = ["icon", "iconAt", "iconPlace", "iconShape", "iconFill"];
const SHAPE_FIELDS = ["align", "valign", ...SHAPE_ICON];
/** `icon` values that mean no icon on a rect or ellipse. */
const noIcon = (v: unknown) => v === null || v === LINK_ICON_NONE;

/** Fields an op may set, per element type (all types: x, y, w, h, style). */
const TYPE_FIELDS: Record<string, string[]> = {
   rect: ["label", "runs", ...SHAPE_FIELDS],
   ellipse: ["label", "runs", ...SHAPE_FIELDS],
   text: ["text", "runs", "fontSize", "weight", "align"],
   arrow: ["label", "runs", "bend", "route", "heads"],
   // A note's or html element's text is its file: `markdown`, `html` write it. A terminal is the user's shell.
   note: ["frame", "markdown"],
   html: ["frame", "fit", "html"],
   terminal: [],
   brace: ["label", "runs", "facing", "labelAt"],
   icon: ["label", "runs", "name", "labelAt", "shape"],
   // A link's page is its url (the user edits it); the agent sets its chip's text and icon.
   link: ["label", "icon"],
   // Dropped by the user; only its box changes. A file is a fixed-size card: move only.
   image: [],
   // `frameId` too (all but pins take it): frames nest (ADR 0044).
   frame: ["name", "collapsed"],
   // Shows a live Task (ADR 0041): only its box changes; the Task changes with task_update.
   task: [],
   // The Workspace's changes, live: what it shows.
   diff: ["scope", "sha"],
};
/** Box fields: a change of one moves an element's center, so its frame may change. */
const PLACE = ["x", "y", "w", "h"];
/** Fields that are a file's text, not the element's: written to the file. */
const CONTENT = ["markdown", "html"];
/** What a create may carry besides the box, per type (a create names more types than an update changes). */
const CREATE_FIELDS: Record<string, string[]> = { file: [] };
const BOX = ["x", "y", "w", "h", "style"];
const SET_FIELDS = Object.keys(EDIT_OPS.update.properties.set.properties);

/** Why `op` does not match its op's schema; null when it does. */
/** A task card's `w`, `h` held to the card limits. */
const sizeOf = (w: number, h: number) => {
   const [cw, ch] = clampTaskSize(w, h);
   return { w: cw, h: ch };
};

function schemaError(op: unknown): string | null {
   const name = (op as { op?: unknown } | null)?.op;
   if (typeof name !== "string" || !Object.hasOwn(EDIT_OPS, name))
      return `unknown op ${JSON.stringify(name)} (use ${Object.keys(EDIT_OPS).join(", ")})`;
   const r = EDIT_OPS[name as keyof typeof EDIT_OPS].validate(op);
   if (r.valid) return null;
   const e = r.errors[0];
   return `${e?.instanceLocation || "/"}: ${e?.error ?? "invalid"}`;
}

/** The height of a text: its lines at its font size (the largest run's on a line), plus padding. */
const textHeight = (text: string, fontSize: number, runs?: readonly Run[]) =>
   Math.round(linesHeight(text, runs, fontSize) + TEXT_PAD.y * 2);

const pick = (o: Record<string, unknown>, keys: string[]) =>
   Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

/** Indexes of the ops that copy a file (`create` of an `image` or `file` with a `source`) and their sources. */
export function sourceOps(ops: readonly unknown[]): { index: number; source: string }[] {
   return ops.flatMap((raw, index) => {
      const o = raw as { op?: unknown; type?: unknown; source?: unknown } | null;
      return o?.op === "create" &&
         (o.type === "image" || o.type === "file") &&
         typeof o.source === "string"
         ? [{ index, source: o.source }]
         : [];
   });
}

/** `op` with its x, y (create, update) moved by `dx`, `dy`: from a subcanvas's local coordinates to the board's. */
function toBoard(op: EditOp, dx: number, dy: number): EditOp {
   if (!dx && !dy) return op;
   const at = <T extends { x?: number; y?: number }>(o: T): T => ({
      ...o,
      ...(o.x !== undefined ? { x: o.x + dx } : {}),
      ...(o.y !== undefined ? { y: o.y + dy } : {}),
   });
   if (op.op === "create") return at(op);
   if (op.op === "update") return { ...op, set: at(op.set) };
   return op;
}

/** Stands in for a copied file while a call is only checked (`planEdit` with `added: "dry"`). */
const DRY: AddedFile = {
   path: "canvas/files/dry",
   name: "dry",
   size: 0,
   mime: "image/png",
   natural_w: null,
   natural_h: null,
};

/**
 * Turns a `canvas_edit` call into ops on `doc`, checked by applying them in order: all or nothing.
 * `ref`s name new elements; later ops use them wherever an id goes. New elements get `createdBy`
 * `origin`. Throws `EditError` with the op's index when an op is invalid or cannot apply.
 *
 * Members of subcanvases (collapsed frames) are not on the board: ops reach them only with `in`, the
 * subcanvas's id. Then x, y and arrow points are local (0, 0 is the frame's top-left corner), new
 * elements go in it, ops reach only its members and this call's refs, and a z-order index counts its
 * members only.
 */
export function planEdit(
   doc: CanvasDoc,
   input: { ops: unknown[]; in?: string },
   origin: string,
   now = Date.now(),
   /** Lucide's icon names, to check `name` against (the caller loads them when an op names an icon). */
   icons?: ReadonlySet<string>,
   /**
    * The files copied for `image` and `file` creates (`sourceOps`), by op index; `"dry"`: not copied
    * yet, check everything else (the caller copies after this passes, then plans again).
    */
   added: ReadonlyMap<number, AddedFile> | "dry" = new Map(),
   /** The ids of all Tasks, to check a task card's `taskId` (the caller loads them when an op makes one). */
   tasks?: ReadonlySet<string>,
   /** Whether a URL shows live: a Linear issue or a PR (a link to it gets that card's size). */
   liveLink?: (url: string) => LiveLink | null,
): EditPlan {
   const refs = new Map<string, string>();
   const created: EditPlan["created"] = [];
   const groups: EditPlan["groups"] = [];
   const existing: EditPlan["existing"] = [];
   const files: EditPlan["files"] = [];
   const writes: EditPlan["writes"] = [];
   const ops: Op[] = [];
   let cur = doc;
   const id = (x: string) => refs.get(x) ?? x;
   // The subcanvas the call works in: its frame's corner is the origin of the call's coordinates.
   const sub = input.in;
   let ox = 0;
   let oy = 0;
   if (sub !== undefined) {
      const error = subcanvasError(doc, sub);
      if (error) throw new EditError(`canvas_edit: ${error}. Nothing was changed.`);
      const f = doc.elements.find((e) => e.id === sub)!;
      ox = f.x;
      oy = f.y;
   }
   /** The ids of the members of `sub` in `d`, in z-order. */
   const membersIn = (d: CanvasDoc, except?: ReadonlySet<string>) => {
      const folded = foldedMembers(d);
      return d.elements.filter((e) => folded.get(e.id) === sub && !except?.has(e.id));
   };
   /** With `in`: the frame `e` is in by its center: the deepest open frame in `sub` there, else `sub`. */
   const placeIn = (d: CanvasDoc, e: CanvasElement): string => {
      const f = d.elements.find((x) => x.id === sub)!;
      return frameByPlace(subcanvasDoc(d, sub!), moved(e, -f.x, -f.y)) ?? sub!;
   };
   /** The ops that put the elements `ids` in the frame their place says (after a move). */
   const refit = (d: CanvasDoc, ids: readonly string[]): Op[] => {
      if (sub === undefined) return refitOps(d, ids);
      return d.elements.flatMap((e): Op[] => {
         if (!ids.includes(e.id) || !framable(e)) return [];
         const to = placeIn(d, e);
         return frameIdOf(e) === to ? [] : [{ op: "update", id: e.id, patch: { frameId: to } }];
      });
   };

   for (const [i, raw] of input.ops.entries()) {
      const fail = (msg: string): never => {
         const name = (raw as { op?: unknown } | null)?.op;
         throw new EditError(
            `op ${i}${typeof name === "string" && Object.hasOwn(EDIT_OPS, name) ? ` (${name})` : ""}: ${msg}. Nothing was changed.`,
         );
      };
      const bad = schemaError(raw);
      if (bad) fail(bad);
      const op = toBoard(raw as EditOp, ox, oy);
      const step: Op[] = [];
      /** Ops that follow from the step, in order, each on the board after the ones before. */
      const after: ((d: CanvasDoc) => Op[])[] = [];
      let folded: Map<string, string> | undefined;
      /**
       * The element id an op names (id or ref), when the op may reach it: with `in` a member of the
       * subcanvas, else one on the board (not folded into a subcanvas). Unknown ids pass (the op fails).
       * Never a comment: the Agent reads comments, it does not change them.
       */
      const reach = (x: string): string => {
         const el = id(x);
         if (cur.elements.some((e) => e.id === el && e.type === "comment"))
            fail(
               `${x} is a comment: a comment is the user's, canvas_edit cannot change, move or delete it`,
            );
         folded ??= foldedMembers(cur);
         const f = folded.get(el);
         if (sub !== undefined) {
            if (f !== sub && cur.elements.some((e) => e.id === el))
               fail(
                  `${x} is not in subcanvas ${sub}: with "in", ops reach only its members and the refs of this call`,
               );
         } else if (f) fail(`${inSubcanvasHint(x, f)} and its local coordinates`);
         return el;
      };
      /**
       * A z-order index of the call on the board. With `in` it counts only the subcanvas's members
       * (but `except`, the ones that move): the board index of the member at that place, or
       * undefined (on top) past the last one.
       */
      const boardIndex = (k: number, except?: ReadonlySet<string>): number | undefined => {
         if (sub === undefined) return k;
         const at = membersIn(cur, except)[k];
         if (!at) return undefined;
         return (except ? cur.elements.filter((e) => !except.has(e.id)) : cur.elements).indexOf(at);
      };
      const target = (end: ArrowEnd): ArrowEnd =>
         "element" in end ? { element: reach(end.element) } : { x: end.x + ox, y: end.y + oy };
      /**
       * The frame a `frameId` names (id or ref); null for "" or null: in none. With `in`, the
       * subcanvas or a frame in it. Never `self` (the element that gets it) or a frame inside it.
       */
      const frameTarget = (v: string | null, self?: string): string | null => {
         const stay = `with "in", elements stay in subcanvas ${sub}: frameId can only be ${sub} or a frame in it (or left out)`;
         if (v === null || v === "") {
            if (sub !== undefined) fail(stay);
            return null;
         }
         const f = cur.elements.find((e) => e.id === id(v));
         if (!f || !isFrame(f)) return fail(`frameId ${v} is not a frame`);
         folded ??= foldedMembers(cur);
         const up = folded.get(f.id);
         if (sub !== undefined) {
            if (f.id !== sub && up !== sub) fail(stay);
         } else if (f.collapsed)
            fail(
               `frameId ${v} is a subcanvas (a collapsed frame): make new elements in it with "in": "${f.id}"; board elements cannot move into it`,
            );
         else if (up) fail(`frameId ${inSubcanvasHint(v, up)}; board elements cannot move into it`);
         if (self && (f.id === self || isInside(cur, f.id, self)))
            fail(
               `frame ${self} cannot go in frame ${f.id}: ${f.id} is ${self} or a frame inside it`,
            );
         return f.id;
      };
      /** Why frame `x` cannot turn into a subcanvas (a subcanvas cannot hold a subcanvas); null when it can. */
      const collapseError = (x: string): string | null => {
         const shut = (y: string) =>
            cur.elements.some((e) => e.id === y && isFrame(e) && e.collapsed);
         const above = ancestors(cur, x).find(shut);
         if (above)
            return `frame ${x} is inside subcanvas ${above}: a subcanvas cannot hold a subcanvas`;
         const below = descendants(cur, x).find(shut);
         if (below)
            return `frame ${x} holds subcanvas ${below}: a subcanvas cannot hold a subcanvas`;
         return null;
      };
      const iconName = (name: string) => {
         if (icons && !icons.has(name)) {
            const like = similarNames(icons, name);
            fail(
               `unknown icon "${name}": use a Lucide icon name in kebab-case, e.g. "database"${like.length ? ` (similar: ${like.join(", ")})` : ""}`,
            );
         }
      };
      /** A link chip's icon: favicon, none or a Lucide name. */
      const linkIcon = (icon: string) => {
         if (icon !== LINK_ICON_FAVICON && icon !== LINK_ICON_NONE) iconName(icon);
      };
      const allowed = (type: string, o: Record<string, unknown>, keys: string[]) => {
         const ok = new Set([
            ...(type === "arrow" ? ["style"] : BOX),
            ...(TYPE_FIELDS[type] ?? CREATE_FIELDS[type]!),
            ...(framable({ type }) ? ["frameId"] : []),
         ]);
         const wrong = keys.filter((k) => o[k] !== undefined && !ok.has(k));
         if (wrong.length) fail(`${wrong.join(", ")} cannot be set on a ${type}`);
      };
      switch (op.op) {
         case "create": {
            const o = op as Record<string, unknown> & typeof op;
            if (op.markdown !== undefined && op.type !== "note")
               fail(`markdown is for notes, not a ${op.type}`);
            if (op.html !== undefined && op.type !== "html")
               fail(`html is for html elements, not a ${op.type}`);
            if (op.url !== undefined && op.type !== "link")
               fail(`url is for links, not a ${op.type}`);
            if (op.display !== undefined && op.type !== "link")
               fail(`display is for links, not a ${op.type}`);
            if (op.source !== undefined && op.type !== "image" && op.type !== "file")
               fail(`source is for images and files, not a ${op.type}`);
            if (op.taskId !== undefined && op.type !== "task")
               fail(`taskId is for task cards, not a ${op.type}`);
            if (sub !== undefined && op.type === "frame" && op.collapsed)
               fail(`subcanvas ${sub} cannot hold a subcanvas: leave out collapsed`);
            allowed(op.type, o, SET_FIELDS);
            if (op.ref !== undefined) {
               if (refs.has(op.ref)) fail(`ref ${op.ref} is used twice`);
               if (cur.elements.some((e) => e.id === op.ref))
                  fail(`ref ${op.ref} is the id of an element; pick another name`);
            }
            if (op.type === "task") {
               if (op.taskId === undefined)
                  fail("a task card needs a taskId (make the Task first with task_add)");
               if (!tasks) fail("the task list could not be read");
               if (!tasks!.has(op.taskId!))
                  fail(
                     `no Task ${op.taskId}: make it first with task_add, or find it with task_list`,
                  );
               // One card per task (ADR 0041): the card it has is the answer.
               const had = cur.elements.find((e) => e.type === "task" && e.taskId === op.taskId);
               if (had) {
                  if (op.ref !== undefined) refs.set(op.ref, had.id);
                  existing.push({
                     ...(op.ref !== undefined ? { ref: op.ref } : {}),
                     id: had.id,
                     taskId: op.taskId!,
                  });
                  break;
               }
            }
            // Runs style the text field; their texts joined are that text (ADR 0048).
            const runInput = op.runs as Run[] | undefined;
            const runField = textFieldOf(op);
            const joined = runInput ? plainOf(runInput) : undefined;
            if (runInput && runField && op[runField] !== undefined && op[runField] !== joined)
               fail(`runs texts joined must equal ${runField} (or leave ${runField} out)`);
            const runsNow = normalizeRuns(runInput);
            const newIdOf = newId(op.type);
            const base = {
               id: newIdOf,
               createdAt: now,
               createdBy: origin,
               style: op.style ?? {},
            };
            let el: CanvasElement;
            if (op.type === "arrow") {
               if (!op.from || !op.to) fail("an arrow needs from and to");
               const arrow = {
                  ...base,
                  type: "arrow" as const,
                  x: 0,
                  y: 0,
                  w: 0,
                  h: 0,
                  from: target(op.from!),
                  to: target(op.to!),
                  bend: op.bend ?? 0,
                  ...(op.route ? { route: op.route } : {}),
                  heads: op.heads ?? "end",
                  label: op.label ?? "",
               };
               for (const end of [arrow.from, arrow.to])
                  if ("element" in end && !cur.elements.some((e) => e.id === end.element))
                     fail(`no element ${end.element}`);
               const sw = STROKE[styleOf(arrow).strokeWidth];
               el = { ...arrow, ...arrowBounds(arrowGeo(cur, arrow, sw)) };
            } else {
               if (op.from || op.to) fail(`from and to are for arrows, not a ${op.type}`);
               if (op.x === undefined || op.y === undefined) fail(`a ${op.type} needs x and y`);
               if (op.type === "note") {
                  const path = newNotePath();
                  files.push({ path, content: op.markdown ?? "" });
                  el = {
                     ...base,
                     type: "note",
                     x: op.x!,
                     y: op.y!,
                     w: op.w ?? NOTE_SIZE[0],
                     h: op.h ?? NOTE_SIZE[1],
                     path,
                     ...(op.frame ? { frame: op.frame } : {}),
                  };
               } else if (op.type === "html") {
                  const path = newNotePath("html");
                  files.push({ path, content: op.html ?? "" });
                  el = {
                     ...base,
                     type: "html",
                     x: op.x!,
                     y: op.y!,
                     w: op.w ?? HTML_SIZE[0],
                     h: op.h ?? HTML_SIZE[1],
                     path,
                     ...(op.frame ? { frame: op.frame } : {}),
                     ...(op.fit ? { fit: op.fit } : {}),
                  };
               } else if (op.type === "link") {
                  if (op.url === undefined) fail("a link needs a url (http or https)");
                  const url = webUrl(op.url!);
                  if (!url) fail(`${op.url} is not a web URL: a link takes an http or https URL`);
                  // The user's paste makes a link centered on a point, with the default look.
                  const display = op.display ?? "card";
                  const live = liveLink?.(url!) ?? null;
                  const size = linkSize(display, undefined, live);
                  const w = op.w ?? size.w;
                  const h = op.h ?? size.h;
                  if (typeof op.icon === "string") linkIcon(op.icon);
                  const label = op.label?.trim();
                  el = {
                     ...makeLink(url!, { x: 0, y: 0 }, display, origin, live),
                     ...base,
                     x: op.x!,
                     y: op.y!,
                     w,
                     h,
                     ...(label ? { label } : {}),
                     ...(typeof op.icon === "string" ? { icon: op.icon } : {}),
                  };
               } else if (op.type === "image" || op.type === "file") {
                  if (op.source === undefined)
                     fail(`${op.type === "image" ? "an image" : "a file"} needs a source: a path`);
                  const f =
                     added === "dry"
                        ? { ...DRY, mime: op.type === "image" ? "image/png" : "" }
                        : added.get(i);
                  if (!f) return fail("its file was not copied");
                  if (op.type === "image" && !isImage(f))
                     fail(
                        `${op.source} is not an image the board shows (PNG, JPEG, GIF or WebP; it is ${f.mime}): create a file instead`,
                     );
                  if (op.type === "file" && isImage(f))
                     fail(`${op.source} is an image (${f.mime}): create an image instead`);
                  // As a drop: an image at its natural size, scaled to fit; give one side and the ratio holds.
                  const d = defaultSize(f);
                  const image = op.type === "image";
                  const w =
                     op.w ??
                     (image && op.h !== undefined
                        ? Math.max(1, Math.round((op.h * d.w) / d.h))
                        : d.w);
                  const h =
                     op.h ??
                     (image && op.w !== undefined
                        ? Math.max(1, Math.round((op.w * d.h) / d.w))
                        : d.h);
                  el = {
                     ...fileElement(f, { x: op.x!, y: op.y!, w, h }, origin, now),
                     ...base,
                  } as CanvasElement;
               } else if (op.type === "brace") {
                  const box = {
                     x: op.x!,
                     y: op.y!,
                     w: op.w ?? BRACE_SIZE[0],
                     h: op.h ?? BRACE_SIZE[1],
                  };
                  el = {
                     ...makeBrace(box, DEFAULT_STYLE, {
                        facing: op.facing,
                        label: op.label,
                        style: base.style,
                     }),
                     ...base,
                     ...(op.labelAt ? { labelAt: op.labelAt } : {}),
                  } as CanvasElement;
               } else if (op.type === "icon") {
                  if (!op.name) fail('an icon needs a name: a Lucide icon name such as "database"');
                  iconName(op.name!);
                  if (op.w !== undefined && op.h !== undefined && op.w !== op.h)
                     fail("an icon is square: give one size (w), or w and h equal");
                  const size = op.w ?? op.h ?? ICON_SIZE;
                  el = {
                     ...makeIcon(op.name!, { x: op.x!, y: op.y!, size }, DEFAULT_STYLE, {
                        label: op.label,
                        style: base.style,
                     }),
                     ...base,
                     ...(op.labelAt ? { labelAt: op.labelAt } : {}),
                  } as CanvasElement;
               } else if (op.type === "frame") {
                  // As the frame tool: elements wholly inside join it.
                  const box = {
                     x: op.x!,
                     y: op.y!,
                     w: op.w ?? FRAME_SIZE[0],
                     h: op.h ?? FRAME_SIZE[1],
                  };
                  el = { ...makeFrame(box, { name: op.name, collapsed: op.collapsed }), ...base };
                  after.push((d) => captureOps(d, newIdOf));
               } else if (op.type === "diff") {
                  const scope = op.scope ?? "uncommitted";
                  if (scope === "commit" && !op.sha) fail("a diff of a commit needs sha");
                  if (scope !== "commit" && op.sha) fail("sha is for the commit scope");
                  el = {
                     ...base,
                     type: "diff",
                     x: op.x!,
                     y: op.y!,
                     w: op.w ?? DIFF_SIZE[0],
                     h: op.h ?? DIFF_SIZE[1],
                     scope,
                     ...(op.sha ? { sha: op.sha } : {}),
                  };
               } else if (op.type === "task") {
                  el = {
                     ...base,
                     type: "task",
                     x: op.x!,
                     y: op.y!,
                     ...sizeOf(op.w ?? TASK_CARD_SIZE[0], op.h ?? TASK_CARD_SIZE[1]),
                     taskId: op.taskId!,
                  };
               } else if (op.type === "text") {
                  const text = joined ?? op.text ?? "";
                  const fontSize = op.fontSize ?? FONT.m;
                  el = {
                     ...base,
                     type: "text",
                     x: op.x!,
                     y: op.y!,
                     w: op.w ?? 0,
                     h: op.h ?? textHeight(text, fontSize, runsNow),
                     text,
                     fontSize,
                     weight: op.weight ?? "normal",
                     align: op.align ?? "start",
                  };
               } else {
                  const type = op.type as "rect" | "ellipse";
                  const [w, h] = DEFAULT_SIZE[type];
                  if (typeof op.icon === "string" && !noIcon(op.icon)) iconName(op.icon);
                  el = {
                     ...base,
                     type,
                     x: op.x!,
                     y: op.y!,
                     w: op.w ?? w,
                     h: op.h ?? h,
                     label: op.label ?? "",
                     ...pick(
                        o,
                        SHAPE_FIELDS.filter(
                           (k) => o[k] !== undefined && !(k === "icon" && noIcon(o[k])),
                        ),
                     ),
                  } as CanvasElement;
               }
            }
            if (runInput && runField)
               el = {
                  ...el,
                  [runField]: joined,
                  ...(runsNow ? { runs: runsNow } : {}),
               } as CanvasElement;
            // In the frame it names, else in the open frame its center is in; with `in`, in the
            // deepest frame in the subcanvas there, else in the subcanvas.
            const inFrame =
               op.frameId !== undefined
                  ? frameTarget(op.frameId)
                  : sub !== undefined
                    ? placeIn(cur, el)
                    : undefined;
            if (inFrame) el = { ...el, frameId: inFrame };
            if (op.ref !== undefined) refs.set(op.ref, newIdOf);
            created.push({
               ...(op.ref !== undefined ? { ref: op.ref } : {}),
               id: newIdOf,
               type: op.type,
            });
            const index = op.index === undefined ? undefined : boardIndex(op.index);
            const create: Op = {
               op: "create",
               element: el,
               ...(index !== undefined ? { index } : {}),
            };
            step.push(
               ...(op.frameId === undefined && sub === undefined
                  ? placeCreates(cur, [create])
                  : [create]),
            );
            break;
         }
         case "update": {
            const el = cur.elements.find((e) => e.id === reach(op.id));
            if (!el) fail(`no element ${op.id}`);
            const set = op.set as Record<string, unknown>;
            const keys = Object.keys(set);
            if (!keys.length) fail("set is empty");
            if (isUnknownElement(el!))
               fail(
                  `${op.id} is of type "${el!.type}", unknown to this build (a newer version wrote it): it can only be moved or deleted`,
               );
            // Files keep their box; they can still be put in a frame.
            if (!TYPE_FIELDS[el!.type] && !(framable(el!) && keys.every((k) => k === "frameId")))
               fail(`a ${el!.type} cannot be changed with canvas_edit`);
            allowed(el!.type, set, keys);
            for (const k of CONTENT)
               if (typeof set[k] === "string" && "path" in el!)
                  writes.push({ path: el!.path, content: set[k] as string });
            const patch = pick(
               set,
               keys.filter((k) => !CONTENT.includes(k) && k !== "frameId"),
            );
            const unset: string[] = [];
            if (set.frameId !== undefined) {
               const to = frameTarget(set.frameId as string | null, el!.id);
               if (to && to !== frameIdOf(el!)) patch.frameId = to;
               if (!to && frameIdOf(el!)) unset.push("frameId");
            }
            // Opening a subcanvas is the user's Turn back into frame: its members move inside it.
            if (set.collapsed === false) {
               delete patch.collapsed;
               if (el!.type === "frame" && el!.collapsed) after.push((d) => expandOps(d, el!.id));
            }
            // Turning a frame into a subcanvas takes the side chat pins inside it, as the user's does.
            if (set.collapsed === true && el!.type === "frame" && !el!.collapsed) {
               const why = collapseError(el!.id);
               if (why) fail(why);
               delete patch.collapsed;
               after.push((d) => collapseOps(d, el!.id));
            }
            // A subcanvas's card moves as the user drags it: its members go with it (`move`), so
            // their local coordinates stay.
            if (el!.type === "frame" && el!.collapsed && set.collapsed !== false) {
               const dx = (set.x as number | undefined) ?? el!.x;
               const dy = (set.y as number | undefined) ?? el!.y;
               delete patch.x;
               delete patch.y;
               if (dx !== el!.x || dy !== el!.y)
                  after.push(() => [{ op: "move", ids: [el!.id], dx: dx - el!.x, dy: dy - el!.y }]);
            }
            // Membership follows the place: a frame's new box takes what is wholly inside it; an
            // element moved or resized (a frame too) joins the frame its center is in (unless it
            // names one). Turning back into a frame takes nothing (`expandOps`).
            const placed = keys.some((k) => PLACE.includes(k));
            if (placed && set.frameId === undefined) after.push((d) => refit(d, [el!.id]));
            if (placed && isFrame(el!) && set.collapsed !== false)
               after.push((d) => captureOps(d, el!.id));
            if (el!.type === "task" && (set.w !== undefined || set.h !== undefined))
               Object.assign(
                  patch,
                  sizeOf(
                     (set.w as number | undefined) ?? el!.w,
                     (set.h as number | undefined) ?? el!.h,
                  ),
               );
            if (set.style) patch.style = { ...el!.style, ...(set.style as object) };
            // A link's empty label: the chip shows the short URL again.
            if (el!.type === "link") {
               if (typeof set.icon === "string") linkIcon(set.icon);
               if (typeof set.label === "string") {
                  const label = set.label.trim();
                  if (label) patch.label = label;
                  else {
                     delete patch.label;
                     if (el!.label !== undefined) unset.push("label");
                  }
               }
            }
            // A diff of a commit names it; another scope drops the commit (and its title).
            if (el!.type === "diff" && (set.scope !== undefined || set.sha !== undefined)) {
               const scope = (set.scope as string | undefined) ?? el!.scope;
               if (scope === "commit" && !(set.sha ?? el!.sha))
                  fail("a diff of a commit needs sha");
               if (scope !== "commit" && set.sha !== undefined) fail("sha is for the commit scope");
               if (scope !== "commit")
                  unset.push(...(["sha", "title"] as const).filter((k) => k in el!));
               else if (set.sha !== undefined && set.sha !== el!.sha && "title" in el!)
                  unset.push("title");
            }
            // A rect's or ellipse's icon: a Lucide name, or null (or "none") to remove it.
            if ((el!.type === "rect" || el!.type === "ellipse") && set.icon !== undefined) {
               if (noIcon(set.icon)) {
                  for (const k of SHAPE_ICON) delete patch[k];
                  unset.push(...SHAPE_ICON.filter((k) => k in el!));
               } else iconName(set.icon as string);
            }
            if (el!.type === "link" && set.icon === null) {
               delete patch.icon;
               if (el!.icon !== undefined) unset.push("icon");
            }
            if (el!.type === "icon") {
               if (typeof set.name === "string") iconName(set.name);
               // Icons are square: one size sets both.
               if (set.w !== undefined || set.h !== undefined) {
                  if (set.w !== undefined && set.h !== undefined && set.w !== set.h)
                     fail("an icon is square: give one size (w), or w and h equal");
                  patch.w = patch.h = set.w ?? set.h;
               }
            }
            // Runs (ADR 0048): given, they set the text; the text alone (changed) drops them.
            const field = textFieldOf(el!);
            let runsNow = runsOf(el!);
            if (field && set.runs !== undefined) {
               const given = set.runs as Run[];
               const joined = plainOf(given);
               if (set[field] !== undefined && set[field] !== joined)
                  fail(`runs texts joined must equal ${field} (or leave ${field} out)`);
               patch[field] = joined;
               runsNow = normalizeRuns(given);
               if (runsNow) patch.runs = runsNow;
               else {
                  delete patch.runs;
                  if ("runs" in el!) unset.push("runs");
               }
            } else if (field && set[field] !== undefined) {
               if (set[field] !== (el as Record<string, unknown>)[field]) runsNow = undefined;
               if (!runsNow && "runs" in el!) unset.push("runs");
            }
            // A text's size comes from its content: the View measures it again.
            const resized =
               el!.type === "text" &&
               keys.some((k) => ["text", "runs", "fontSize", "w"].includes(k));
            if (resized && el!.type === "text") {
               const text = (patch.text as string | undefined) ?? el!.text;
               const fontSize = (set.fontSize as number | undefined) ?? el!.fontSize;
               if (set.h === undefined) patch.h = textHeight(text, fontSize, runsNow);
            }
            if (resized && el!.measured) unset.push("measured");
            // Only the file's text: no change to the element.
            if (Object.keys(patch).length || unset.length)
               step.push({
                  op: "update",
                  id: el!.id,
                  patch,
                  ...(unset.length ? { unset } : {}),
               });
            break;
         }
         case "move": {
            const ids = op.ids.map(reach);
            step.push({ op: "move", ids, dx: op.dx, dy: op.dy });
            // Moved elements join the frame they land in; a moved frame's descendants go with it.
            const moving = new Set(ids);
            const loose = ids.filter((x) => !ancestors(cur, x).some((a) => moving.has(a)));
            after.push((d) => refit(d, loose));
            break;
         }
         case "align":
         case "distribute": {
            const ids = op.ids.map(reach);
            const how: Arrange =
               op.op === "align" ? { align: op.to as AlignTo } : { distribute: op.axis as Axis };
            if (!canArrange(cur, ids, op.op))
               fail(
                  op.op === "align"
                     ? "align needs 2 or more elements, or one in a frame"
                     : "distribute needs 3 or more elements",
               );
            const moves = arrangeOps(cur, ids, how);
            step.push(...moves);
            const moving = new Set(movedIds(moves));
            const loose = [...moving].filter((x) => !ancestors(cur, x).some((a) => moving.has(a)));
            after.push((d) => refit(d, loose));
            break;
         }
         case "connect": {
            if (!op.from && !op.to) fail("give from, to or both");
            for (const end of ["from", "to"] as const) {
               const t = op[end];
               if (t) step.push({ op: "connect", id: reach(op.id), end, target: target(t) });
            }
            break;
         }
         case "delete": {
            const ids = op.ids.map(reach);
            // A subcanvas's members stay where its card is, in its parent frame, as the user's Remove frame.
            for (const id of ids) step.push(...expandOps(cur, id));
            step.push({ op: "delete", ids });
            break;
         }
         case "group": {
            if (
               op.ref !== undefined &&
               (refs.has(op.ref) || cur.elements.some((e) => e.id === op.ref))
            )
               fail(`ref ${op.ref} is already used`);
            let made: ReturnType<typeof groupOps>;
            try {
               made = groupOps(cur, op.ids.map(reach));
            } catch (e) {
               if (e instanceof OpError) return fail(e.message);
               throw e;
            }
            if (op.ref !== undefined) refs.set(op.ref, made.id);
            groups.push({ ...(op.ref !== undefined ? { ref: op.ref } : {}), id: made.id });
            step.push(...made.ops);
            break;
         }
         case "ungroup":
            for (const m of membersOf(cur, id(op.group))) reach(m.id);
            try {
               step.push(...ungroupOps(cur, id(op.group)));
            } catch (e) {
               if (e instanceof OpError) return fail(e.message);
               throw e;
            }
            break;
         case "reorder": {
            const ids = op.ids.map(reach);
            // With `in`, an index counts the subcanvas's other members (see `boardIndex`).
            const to =
               typeof op.to === "number" && sub !== undefined
                  ? (boardIndex(op.to, new Set(ids)) ?? "front")
                  : (op.to as "front" | "back" | number);
            step.push({ op: "reorder", ids, to });
            break;
         }
      }
      const apply = (list: Op[]) => {
         for (const o of list) {
            try {
               cur = applyOp(cur, o).doc;
            } catch (e) {
               if (e instanceof OpError) fail(e.message);
               throw e;
            }
         }
         ops.push(...list);
      };
      apply(step);
      for (const next of after) apply(next(cur));
   }
   const changes = receiptLabel(countChanges(ops))?.replace(/^Canvas: /, "");
   const wrote = writes.length ? `wrote ${writes.length} file${writes.length > 1 ? "s" : ""}` : "";
   const summary = [changes, wrote].filter(Boolean).join(", ") || "no change";
   return { ops, created, groups, existing, summary, files, writes };
}

/**
 * The answer to the Agent: new ids by ref, what changed, and the files of new notes and html
 * elements (relative to `panels/`, and absolute when known) by id.
 */
export function editAnswer(
   plan: EditPlan,
   absNote: (path: string) => string | null = () => null,
): string {
   const refs = Object.fromEntries(
      [...plan.created, ...plan.groups, ...plan.existing]
         .filter((c) => c.ref)
         .map((c) => [c.ref, c.id]),
   );
   const fileIds = plan.ops.flatMap((o) =>
      o.op === "create" && (o.element.type === "note" || o.element.type === "html")
         ? [[o.element.id, o.element.path]]
         : [],
   );
   const files = Object.fromEntries(
      fileIds.map(([id, path]) => [id, { path, absPath: absNote(path!) ?? undefined }]),
   );
   const existing = Object.fromEntries(plan.existing.map((e) => [e.taskId, e.id]));
   return JSON.stringify({
      summary: plan.summary,
      ...(Object.keys(refs).length ? { refs } : {}),
      created: plan.created.map((c) => c.id),
      ...(plan.existing.length
         ? {
              existing,
              note: "These Tasks have a card on the board already (one card per Task): no second card was made; `existing` gives their cards by Task id.",
           }
         : {}),
      ...(plan.groups.length ? { groups: plan.groups.map((g) => g.id) } : {}),
      ...(fileIds.length ? { files } : {}),
   });
}
