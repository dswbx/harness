import { FONT, LEADING, type Weight } from "./look";
import type { CanvasElement, Run } from "./schema";

// Runs (ADR 0048): an element's text cut into styled pieces, on top of its plain field. The plain
// field stays the truth; `runs` count only while their texts joined equal it.

/** The plain field `runs` style: `text` for a text, `label` for shapes, arrows, braces and icons. */
export function textFieldOf(el: { type: string }): "text" | "label" | undefined {
   if (el.type === "text") return "text";
   if (["rect", "ellipse", "arrow", "brace", "icon"].includes(el.type)) return "label";
   return undefined;
}

/** The texts of `runs` joined: what the plain field must be for them to count. */
export const plainOf = (runs: readonly Run[]): string => runs.map((r) => r.text).join("");

const MARKS = ["bold", "italic", "underline", "strike"] as const;

/** Whether a run carries a mark (a size is one). */
const marked = (r: Run) => MARKS.some((k) => r[k] === true) || r.size !== undefined;

const sameMarks = (a: Run, b: Run) => MARKS.every((k) => a[k] === b[k]) && a.size === b.size;

/**
 * `runs` as they are written: empty runs dropped, `false` marks dropped, neighbors with equal marks
 * merged. Undefined when no run has a mark (plain text stays plain).
 */
export function normalizeRuns(runs: readonly Run[] | undefined): Run[] | undefined {
   const out: Run[] = [];
   for (const r of runs ?? []) {
      if (!r.text) continue;
      const run: Run = { text: r.text };
      for (const k of MARKS) if (r[k] === true) run[k] = true;
      if (r.size !== undefined) run.size = r.size;
      const last = out[out.length - 1];
      if (last && sameMarks(last, run)) last.text += run.text;
      else out.push(run);
   }
   return out.some(marked) ? out : undefined;
}

/**
 * The element's runs; the one reader. Only when their texts joined equal the plain field exactly:
 * else undefined (an older build edited the text: the formatting is stale and ignored, not deleted).
 */
export function runsOf(el: CanvasElement): Run[] | undefined {
   const field = textFieldOf(el);
   if (!field) return undefined;
   const runs = (el as { runs?: unknown }).runs;
   if (!Array.isArray(runs) || !runs.length) return undefined;
   const plain = (el as unknown as Record<string, unknown>)[field];
   if (typeof plain !== "string") return undefined;
   if (!runs.every((r) => typeof (r as Run | null)?.text === "string")) return undefined;
   return plainOf(runs as Run[]) === plain ? (runs as Run[]) : undefined;
}

/**
 * What a `text` element stores for bold, from the runs as the editor shows them (an element-wide
 * bold weight counts on every run): all text bold -> `weight: "bold"` and no run bold; else
 * `weight: "normal"` and the runs carry `bold`. No text: `weight` stays. Runs come back normalized.
 * Used by the rich editor (a later step).
 * @public
 */
export function textBoldPatch(
   runs: readonly Run[],
   weight: Weight,
): { weight: Weight; runs: Run[] | undefined } {
   const texts = runs.filter((r) => r.text);
   if (!texts.length) return { weight, runs: normalizeRuns(runs) };
   if (texts.every((r) => r.bold === true))
      return { weight: "bold", runs: normalizeRuns(runs.map(({ bold: _, ...r }) => r)) };
   return { weight: "normal", runs: normalizeRuns(runs) };
}

/**
 * The height of `text` in px, without padding: each line as tall as its largest run (`base` px
 * where a run has no size), at `LEADING`. `runs` are the element's valid runs (`runsOf`).
 */
export function linesHeight(text: string, runs: readonly Run[] | undefined, base: number): number {
   const sizes = text.split("\n").map(() => base);
   let line = 0;
   for (const r of runs ?? []) {
      const px = r.size ? FONT[r.size] : base;
      r.text.split("\n").forEach((part, i) => {
         if (i > 0) line++;
         if (part && sizes[line] !== undefined) sizes[line] = Math.max(sizes[line]!, px);
      });
   }
   return sizes.reduce((sum, px) => sum + px * LEADING, 0);
}

/** The largest font size in px of the text: a floor for one line's height. */
export const largestSize = (runs: readonly Run[] | undefined, base: number): number =>
   Math.max(base, ...(runs ?? []).map((r) => (r.size ? FONT[r.size] : base)));
