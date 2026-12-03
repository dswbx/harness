import { pinBox } from "../doc/pin";
import {
   type ArrowElement,
   type CanvasDoc,
   isArrow,
   isBound,
   isUnknownElement,
} from "../doc/schema";
import type { GetInput } from "../tools";
import { boundsOf, touches, union } from "./area";

/** The longest `canvas_get` answer, in characters: more elements are left out. */
export const GET_MAX_CHARS = 40_000;
/** The longest `content` of one note or html element, in characters (`content: true`). */
export const CONTENT_MAX_CHARS = 12_000;

/** The text an element can be found by. */
const textOf = (e: Record<string, unknown>) =>
   ["label", "text", "title", "name"]
      .map((k) => e[k])
      .filter((v): v is string => typeof v === "string")
      .join("\n");

/**
 * What `canvas_get` knows of note and html files: absolute path and text, once read, and the script
 * errors of html elements' frames by element id.
 */
export type NoteLookup = {
   abs: (path: string) => string | null;
   text: (path: string) => string | undefined;
   errors?: (id: string) => readonly string[] | undefined;
};

const NO_NOTES: NoteLookup = { abs: () => null, text: () => undefined };

/** A file's text for `content`, cut at `CONTENT_MAX_CHARS` (`contentCut` then). */
function contentOf(text: string | undefined): Record<string, unknown> {
   if (text === undefined) return {};
   if (text.length <= CONTENT_MAX_CHARS) return { content: text };
   return { content: text.slice(0, CONTENT_MAX_CHARS), contentCut: true };
}

/**
 * Answers `canvas_get`: the matching elements as JSON, in z-order (bottom first), cut at `maxChars`.
 * `absPath` turns an image's or file's `path` (relative to `frontend/`) into the file's absolute path,
 * given as `absPath` so the Agent can read it. A note or html element gets the absolute path of its
 * file from `notes`; `query` also searches the file's text, and `content: true` gives it (cut when
 * long). An html element whose frame reported script errors gets `errors`.
 */
export function canvasGet(
   doc: CanvasDoc,
   input: GetInput,
   maxChars = GET_MAX_CHARS,
   absPath: (path: string) => string | null = () => null,
   notes: NoteLookup = NO_NOTES,
): string {
   let els = doc.elements;
   const missing: string[] = [];
   if (input.ids) {
      const want = new Set(input.ids);
      els = els.filter((e) => want.has(e.id));
      missing.push(...input.ids.filter((id) => !els.some((e) => e.id === id)));
   }
   const area = input.area;
   if (area) els = els.filter((e) => touches(boundsOf(doc, e), area));
   if (input.query) {
      const q = input.query.toLowerCase();
      els = els.filter((e) =>
         (e.type === "note" || e.type === "html" ? (notes.text(e.path) ?? "") : textOf(e))
            .toLowerCase()
            .includes(q),
      );
   }

   const arrowsOf = new Map<string, Pick<ArrowElement, "id" | "from" | "to">[]>();
   for (const a of doc.elements.filter(isArrow))
      for (const end of [a.from, a.to])
         if (isBound(end)) {
            const list = arrowsOf.get(end.element) ?? [];
            if (!list.some((x) => x.id === a.id)) list.push({ id: a.id, from: a.from, to: a.to });
            arrowsOf.set(end.element, list);
         }

   const out: unknown[] = [];
   let chars = 0;
   for (const e of els) {
      const arrows = arrowsOf.get(e.id);
      // A pin on an element follows it: its box is where it is now.
      const abs =
         e.type === "image" || e.type === "file"
            ? absPath(e.path)
            : e.type === "note" || e.type === "html"
              ? notes.abs(e.path)
              : null;
      const el =
         e.type === "pin" ? { ...e, ...pinBox(doc, e) } : abs !== null ? { ...e, absPath: abs } : e;
      const errors = e.type === "html" ? notes.errors?.(e.id) : undefined;
      const item = {
         ...el,
         ...(isUnknownElement(e)
            ? {
                 unknown: `Type "${e.type}" is unknown to this build (a newer version wrote it). It can be moved, resized and deleted, nothing else.`,
              }
            : {}),
         ...(arrows ? { arrows } : {}),
         ...(input.content && (e.type === "note" || e.type === "html")
            ? contentOf(notes.text(e.path))
            : {}),
         ...(errors?.length ? { errors } : {}),
      };
      const len = JSON.stringify(item).length + 1;
      if (chars + len > maxChars) break;
      chars += len;
      out.push(item);
   }
   const result: Record<string, unknown> = {
      total: doc.elements.length,
      bounds: union(doc.elements.map((e) => boundsOf(doc, e))),
      matched: els.length,
   };
   if (out.length < els.length)
      result.cut = `Showing ${out.length} of ${els.length} elements: the answer is too long. Ask with ids, area or query for the others.`;
   if (missing.length) result.missing = missing;
   result.elements = out;
   return JSON.stringify(result);
}
