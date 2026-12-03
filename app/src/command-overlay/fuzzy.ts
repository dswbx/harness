const BOUNDARY = /[\s\-_./·:]/;

/** Greedy match of `q` in `t` from `start` (where its first letter is); null when it runs out. */
function scoreFrom(q: string, t: string, start: number): number | null {
   let score = 0;
   let ti = start;
   let prev = -2;
   for (const ch of q) {
      const at = t.indexOf(ch, ti);
      if (at < 0) return null;
      score += 1;
      if (at === prev + 1) score += 3;
      if (at === 0 || BOUNDARY.test(t[at - 1] ?? "")) score += 2;
      score -= Math.min(at - ti, 5) * 0.1;
      prev = at;
      ti = at + 1;
   }
   return score - start * 0.05;
}

/**
 * Subsequence match of `query` in `text`, case-insensitive, spaces in the query ignored. Higher is better;
 * null: no match. Consecutive letters, word starts and an early start score more; gaps score less. Each
 * place the first letter occurs is tried, so a whole word later in the text beats letters spread early.
 *
 * Example: "nse" in "New Session" matches N, the S of "Session", then e.
 */
export function fuzzyScore(query: string, text: string): number | null {
   const q = query.toLowerCase().replace(/\s+/g, "");
   if (!q) return 0;
   const t = text.toLowerCase();
   let best: number | null = null;
   for (let at = t.indexOf(q[0]!); at >= 0; at = t.indexOf(q[0]!, at + 1)) {
      const s = scoreFrom(q, t, at);
      if (s === null) break;
      if (best === null || s > best) best = s;
   }
   if (best === null) return null;
   if (t.startsWith(q)) best += 4;
   return best - text.length * 0.01;
}

/** The best score over an item's texts (title first; a match in a later text counts less). */
export function bestScore(
   query: string,
   texts: readonly string[],
): { score: number; field: number } | null {
   let best: { score: number; field: number } | null = null;
   texts.forEach((text, field) => {
      const s = fuzzyScore(query, text);
      if (s === null) return;
      const v = s - field * 5;
      if (!best || v > best.score) best = { score: v, field };
   });
   return best;
}

/** `items` that match `query` in any of `texts(item)`, best first (ties keep their order). */
export function fuzzyFilter<T>(
   items: readonly T[],
   query: string,
   texts: (item: T) => readonly string[],
): { item: T; field: number }[] {
   return items
      .flatMap((item, i) => {
         const b = bestScore(query, texts(item));
         return b ? [{ item, field: b.field, score: b.score, i }] : [];
      })
      .sort((a, b) => b.score - a.score || a.i - b.i)
      .map(({ item, field }) => ({ item, field }));
}
