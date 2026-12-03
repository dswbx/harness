import { countChanges, receiptLabel } from "../doc/changes";
import { arrowBounds, arrowGeo } from "../doc/geometry";
import { FONT, LEADING, STROKE, styleOf } from "../doc/look";
import { DEFAULT_SIZE, NOTE_SIZE, newId, TEXT_PAD } from "../doc/make";
import { applyOp, type Op, OpError } from "../doc/ops";
import type { ArrowEnd, CanvasDoc, CanvasElement } from "../doc/schema";
import { newNotePath } from "../notes";
import { EDIT_OPS, type EditOp } from "../tools";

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
   /** What changed, e.g. "+2 elements, moved 1". */
   summary: string;
   /** Note files to make (in `panels/`) before the ops apply. */
   notes: { path: string; markdown: string }[];
};

/** Fields an op may set, per element type (all types: x, y, w, h, style). */
const TYPE_FIELDS: Record<string, string[]> = {
   rect: ["label"],
   ellipse: ["label"],
   text: ["text", "fontSize", "weight", "align"],
   arrow: ["label", "bend", "heads"],
   // A note's text is its file (edited with file tools); a terminal is the user's shell.
   note: [],
   terminal: [],
   // Dropped by the user; only its box changes. A file is a fixed-size card: move only.
   image: [],
};
const BOX = ["x", "y", "w", "h", "style"];
const SET_FIELDS = Object.keys(EDIT_OPS.update.properties.set.properties);

/** Why `op` does not match its op's schema; null when it does. */
function schemaError(op: unknown): string | null {
   const name = (op as { op?: unknown } | null)?.op;
   if (typeof name !== "string" || !Object.hasOwn(EDIT_OPS, name))
      return `unknown op ${JSON.stringify(name)} (use ${Object.keys(EDIT_OPS).join(", ")})`;
   const r = EDIT_OPS[name as keyof typeof EDIT_OPS].validate(op);
   if (r.valid) return null;
   const e = r.errors[0];
   return `${e?.instanceLocation || "/"}: ${e?.error ?? "invalid"}`;
}

/** The height of a text: its lines at its font size, plus padding. */
const textHeight = (text: string, fontSize: number) =>
   Math.round(fontSize * LEADING * Math.max(1, text.split("\n").length) + TEXT_PAD.y * 2);

const pick = (o: Record<string, unknown>, keys: string[]) =>
   Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

/**
 * Turns a `canvas_edit` call into ops on `doc`, checked by applying them in order: all or nothing.
 * `ref`s name new elements; later ops use them wherever an id goes. New elements get `createdBy`
 * `origin`. Throws `EditError` with the op's index when an op is invalid or cannot apply.
 */
export function planEdit(
   doc: CanvasDoc,
   input: { ops: unknown[] },
   origin: string,
   now = Date.now(),
): EditPlan {
   const refs = new Map<string, string>();
   const created: EditPlan["created"] = [];
   const notes: EditPlan["notes"] = [];
   const ops: Op[] = [];
   let cur = doc;
   const id = (x: string) => refs.get(x) ?? x;
   const target = (end: ArrowEnd): ArrowEnd =>
      "element" in end ? { element: id(end.element) } : { x: end.x, y: end.y };

   for (const [i, raw] of input.ops.entries()) {
      const fail = (msg: string): never => {
         const name = (raw as { op?: unknown } | null)?.op;
         throw new EditError(
            `op ${i}${typeof name === "string" && Object.hasOwn(EDIT_OPS, name) ? ` (${name})` : ""}: ${msg}. Nothing was changed.`,
         );
      };
      const bad = schemaError(raw);
      if (bad) fail(bad);
      const op = raw as EditOp;
      const step: Op[] = [];
      const allowed = (type: string, o: Record<string, unknown>, keys: string[]) => {
         const ok = new Set([...(type === "arrow" ? ["style"] : BOX), ...TYPE_FIELDS[type]!]);
         const wrong = keys.filter((k) => o[k] !== undefined && !ok.has(k));
         if (wrong.length) fail(`${wrong.join(", ")} cannot be set on a ${type}`);
      };
      switch (op.op) {
         case "create": {
            const o = op as Record<string, unknown> & typeof op;
            allowed(op.type, o, SET_FIELDS);
            if (op.markdown !== undefined && op.type !== "note")
               fail(`markdown is for notes, not a ${op.type}`);
            if (op.ref !== undefined) {
               if (refs.has(op.ref)) fail(`ref ${op.ref} is used twice`);
               if (cur.elements.some((e) => e.id === op.ref))
                  fail(`ref ${op.ref} is the id of an element; pick another name`);
            }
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
                  notes.push({ path, markdown: op.markdown ?? "" });
                  el = {
                     ...base,
                     type: "note",
                     x: op.x!,
                     y: op.y!,
                     w: op.w ?? NOTE_SIZE[0],
                     h: op.h ?? NOTE_SIZE[1],
                     path,
                  };
               } else if (op.type === "text") {
                  const text = op.text ?? "";
                  const fontSize = op.fontSize ?? FONT.m;
                  el = {
                     ...base,
                     type: "text",
                     x: op.x!,
                     y: op.y!,
                     w: op.w ?? 0,
                     h: op.h ?? textHeight(text, fontSize),
                     text,
                     fontSize,
                     weight: op.weight ?? "normal",
                     align: op.align ?? "start",
                  };
               } else {
                  const type = op.type as "rect" | "ellipse";
                  const [w, h] = DEFAULT_SIZE[type];
                  el = {
                     ...base,
                     type,
                     x: op.x!,
                     y: op.y!,
                     w: op.w ?? w,
                     h: op.h ?? h,
                     label: op.label ?? "",
                  };
               }
            }
            if (op.ref !== undefined) refs.set(op.ref, newIdOf);
            created.push({
               ...(op.ref !== undefined ? { ref: op.ref } : {}),
               id: newIdOf,
               type: op.type,
            });
            step.push({
               op: "create",
               element: el,
               ...(op.index !== undefined ? { index: op.index } : {}),
            });
            break;
         }
         case "update": {
            const el = cur.elements.find((e) => e.id === id(op.id));
            if (!el) fail(`no element ${op.id}`);
            const set = op.set as Record<string, unknown>;
            const keys = Object.keys(set);
            if (!keys.length) fail("set is empty");
            if (!TYPE_FIELDS[el!.type]) fail(`a ${el!.type} cannot be changed with canvas_edit`);
            allowed(el!.type, set, keys);
            const patch = pick(set, keys);
            if (set.style) patch.style = { ...el!.style, ...(set.style as object) };
            // A text's size comes from its content: the View measures it again.
            const resized =
               el!.type === "text" && keys.some((k) => ["text", "fontSize", "w"].includes(k));
            if (resized && el!.type === "text") {
               const text = (set.text as string | undefined) ?? el!.text;
               const fontSize = (set.fontSize as number | undefined) ?? el!.fontSize;
               if (set.h === undefined) patch.h = textHeight(text, fontSize);
            }
            step.push({
               op: "update",
               id: el!.id,
               patch,
               ...(resized && el!.measured ? { unset: ["measured"] } : {}),
            });
            break;
         }
         case "move":
            step.push({ op: "move", ids: op.ids.map(id), dx: op.dx, dy: op.dy });
            break;
         case "connect": {
            if (!op.from && !op.to) fail("give from, to or both");
            for (const end of ["from", "to"] as const) {
               const t = op[end];
               if (t) step.push({ op: "connect", id: id(op.id), end, target: target(t) });
            }
            break;
         }
         case "delete":
            step.push({ op: "delete", ids: op.ids.map(id) });
            break;
         case "reorder":
            step.push({
               op: "reorder",
               ids: op.ids.map(id),
               to: op.to as "front" | "back" | number,
            });
            break;
      }
      for (const o of step) {
         try {
            cur = applyOp(cur, o).doc;
         } catch (e) {
            if (e instanceof OpError) fail(e.message);
            throw e;
         }
      }
      ops.push(...step);
   }
   const summary = receiptLabel(countChanges(ops))?.replace(/^Canvas: /, "") ?? "no change";
   return { ops, created, summary, notes };
}

/**
 * The answer to the Agent: new ids by ref, what changed, and the files of new notes (relative to
 * `panels/`, and absolute when known) by id.
 */
export function editAnswer(
   plan: EditPlan,
   absNote: (path: string) => string | null = () => null,
): string {
   const refs = Object.fromEntries(plan.created.filter((c) => c.ref).map((c) => [c.ref, c.id]));
   const noteIds = plan.ops.flatMap((o) =>
      o.op === "create" && o.element.type === "note" ? [[o.element.id, o.element.path]] : [],
   );
   const notes = Object.fromEntries(
      noteIds.map(([id, path]) => [id, { path, absPath: absNote(path!) ?? undefined }]),
   );
   return JSON.stringify({
      summary: plan.summary,
      ...(Object.keys(refs).length ? { refs } : {}),
      created: plan.created.map((c) => c.id),
      ...(noteIds.length ? { notes } : {}),
   });
}
