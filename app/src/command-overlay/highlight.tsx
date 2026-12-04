import { useEffect, useRef } from "react";
export type Range = readonly [number, number];
export type Segment = { text: string; mark: boolean };

const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/**
 * `text` cut at `ranges` (`[start, end)` UTF-16 offsets, as the core sends them), marked parts flagged.
 * Ranges are clamped, sorted and merged; a bound inside a surrogate pair moves out of it so an emoji is never
 * split.
 */
export function segments(text: string, ranges: readonly Range[]): Segment[] {
   const fix = (i: number, out: boolean) => {
      const n = Math.max(0, Math.min(text.length, i));
      if (n > 0 && n < text.length && isLow(text.charCodeAt(n))) return out ? n + 1 : n - 1;
      return n;
   };
   const sorted = ranges
      .map(([s, e]) => [fix(s, false), fix(e, true)] as [number, number])
      .filter(([s, e]) => e > s)
      .sort((a, b) => a[0] - b[0]);
   const merged: [number, number][] = [];
   for (const r of sorted) {
      const last = merged.at(-1);
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
      else merged.push([...r]);
   }
   const out: Segment[] = [];
   let at = 0;
   for (const [s, e] of merged) {
      if (s > at) out.push({ text: text.slice(at, s), mark: false });
      out.push({ text: text.slice(s, e), mark: true });
      at = e;
   }
   if (at < text.length || out.length === 0) out.push({ text: text.slice(at), mark: false });
   return out;
}

/**
 * Ranges of each query word in `text` (any case), for text the core did not mark (previews). A case-insensitive
 * regex matches on `text` itself, so offsets stay right when lowercasing would change the length ("İ").
 */
export function termRanges(text: string, query: string): Range[] {
   const words = query.split(/[\s"]+/).filter((w) => w.length > 0);
   const out: Range[] = [];
   for (const w of words) {
      const re = new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
      for (const m of text.matchAll(re)) out.push([m.index, m.index + m[0].length]);
   }
   return out;
}

/**
 * The line of a multi-line snippet that holds the first range, with its ranges moved to it (a Terminal hit's
 * snippet has 2 lines around its match; a row shows one).
 */
export function focusLine(
   text: string,
   ranges: readonly Range[],
): { text: string; ranges: Range[] } {
   if (!text.includes("\n")) return { text, ranges: [...ranges] };
   const first = ranges.length ? Math.min(...ranges.map((r) => r[0])) : 0;
   const start = text.lastIndexOf("\n", first - 1) + 1;
   const nl = text.indexOf("\n", first);
   const end = nl < 0 ? text.length : nl;
   return {
      text: text.slice(start, end),
      ranges: ranges
         .filter(([s, e]) => s < end && e > start)
         .map(([s, e]) => [Math.max(s, start) - start, Math.min(e, end) - start] as const),
   };
}

/** `text` with its ranges in `<mark>` elements (React nodes, never an HTML string). */
export function Highlighted({
   text,
   ranges,
   className,
}: {
   text: string;
   ranges: readonly Range[];
   className?: string;
}) {
   return (
      <span className={className}>
         {segments(text, ranges).map((s, i) =>
            s.mark ? (
               // biome-ignore lint/suspicious/noArrayIndexKey: segments are fixed for the text.
               <mark key={i} className="rounded-sm bg-sky-400/30 text-foreground">
                  {s.text}
               </mark>
            ) : (
               s.text
            ),
         )}
      </span>
   );
}

/** The CSS highlight (`::highlight(overlay-query)` in `index.css`) that marks query words in rendered previews. */
const QUERY_HIGHLIGHT = "overlay-query";

/**
 * Marks each query word in the text under `box` with a CSS highlight, so rendered Markdown keeps its DOM. Words are
 * found per text node: a word split by markup (`por**t**`) is not marked. Runs again when `deps` change.
 * `onFirst` gets the first marked word each time.
 */
export function useQueryHighlight(
   box: React.RefObject<HTMLElement | null>,
   query: string,
   deps: unknown,
   onFirst?: (first: globalThis.Range) => void,
) {
   const first = useRef(onFirst);
   first.current = onFirst;
   // biome-ignore lint/correctness/useExhaustiveDependencies: `deps` stands for the rendered content.
   useEffect(() => {
      const root = box.current;
      if (
         !root ||
         typeof CSS === "undefined" ||
         !CSS.highlights ||
         typeof Highlight === "undefined"
      )
         return;
      const found: globalThis.Range[] = [];
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
         for (const [s, e] of termRanges(n.nodeValue ?? "", query)) {
            const r = document.createRange();
            r.setStart(n, s);
            r.setEnd(n, e);
            found.push(r);
         }
      }
      if (found.length === 0) return;
      first.current?.(found[0]!);
      CSS.highlights.set(QUERY_HIGHLIGHT, new Highlight(...found));
      return () => void CSS.highlights.delete(QUERY_HIGHLIGHT);
   }, [box, query, deps]);
}
