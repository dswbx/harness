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

export const MARKS = ["bold", "italic", "underline", "strike"] as const;
export type Mark = (typeof MARKS)[number];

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
 * Used by the rich editor.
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

/** The text as lines of runs: each `\n` starts a new line; empty lines have no runs. */
export function linesOf(plain: string, runs: readonly Run[] | undefined): Run[][] {
   const lines: Run[][] = [[]];
   for (const r of runs?.length ? runs : [{ text: plain }]) {
      r.text.split("\n").forEach((part, i) => {
         if (i > 0) lines.push([]);
         if (part) lines[lines.length - 1]!.push({ ...r, text: part });
      });
   }
   return lines;
}

/**
 * The height of `text` in px, without padding: each line as tall as its largest run (`base` px
 * where a run has no size), at `LEADING`. `runs` are the element's valid runs (`runsOf`).
 */
export function linesHeight(text: string, runs: readonly Run[] | undefined, base: number): number {
   return linesOf(text, runs).reduce(
      (sum, line) =>
         sum + Math.max(base, ...line.map((r) => (r.size ? FONT[r.size] : base))) * LEADING,
      0,
   );
}

/** The largest font size in px of the text: a floor for one line's height. */
export const largestSize = (runs: readonly Run[] | undefined, base: number): number =>
   Math.max(base, ...(runs ?? []).map((r) => (r.size ? FONT[r.size] : base)));

/** Whether all, some or none of the text has a mark. */
export type MarkState = "on" | "mixed" | "off";

/**
 * The element's text as runs covering all of it, with an element-wide bold weight counted on every
 * run (what the editor shows). Empty for no text.
 */
export function coveredRuns(el: CanvasElement): Run[] {
   const field = textFieldOf(el);
   if (!field) return [];
   const plain = (el as unknown as Record<string, unknown>)[field];
   if (typeof plain !== "string" || !plain) return [];
   const runs = runsOf(el) ?? [{ text: plain }];
   return el.type === "text" && el.weight === "bold"
      ? runs.map((r) => ({ ...r, bold: true }))
      : runs;
}

/** The state of `mark` over the text of `els` (elements without text count for nothing). */
export function markState(els: readonly CanvasElement[], mark: Mark): MarkState {
   let on = 0;
   let off = 0;
   for (const r of els.flatMap(coveredRuns)) {
      if (!r.text) continue;
      if (r[mark]) on++;
      else off++;
   }
   return on && off ? "mixed" : on ? "on" : "off";
}

/**
 * What an element stores for `runs` covering its text (as the editor shows them), besides the plain
 * field: the `runs` normalized (a `text` element's bold goes to `weight`, see `textBoldPatch`), and
 * `runs` in `unset` when none are needed any more.
 */
export function richPatch(
   el: CanvasElement,
   runs: readonly Run[],
): { patch: Record<string, unknown>; unset?: string[] } {
   const patch: Record<string, unknown> = {};
   let next: Run[] | undefined;
   if (el.type === "text") {
      const b = textBoldPatch(runs, el.weight);
      patch.weight = b.weight;
      next = b.runs;
   } else next = normalizeRuns(runs);
   if (next) patch.runs = next;
   return { patch, ...(!next && "runs" in el ? { unset: ["runs"] } : {}) };
}

/**
 * The update that sets (`on`) or clears `mark` on all of the element's text: `patch` and the
 * fields to `unset`; undefined when the element has no text field. A `text` element's bold goes
 * through `weight` (no run carries it).
 */
export function markPatch(
   el: CanvasElement,
   mark: Mark,
   on: boolean,
): { patch: Record<string, unknown>; unset?: string[] } | undefined {
   if (!textFieldOf(el)) return undefined;
   const runs = coveredRuns(el).map(({ [mark]: _, ...rest }) =>
      on ? { ...rest, [mark]: true } : rest,
   );
   const u = richPatch(el, runs);
   // Without text, the weight is what the next typing gets.
   if (mark === "bold" && el.type === "text" && !runs.length)
      u.patch.weight = on ? "bold" : "normal";
   return u;
}
