import type { Word } from "../ws";

export type LabelRef = { id: string; label: string };
export type LabelFix = { from: string; to: string; id: string; score: number; startMs: number };

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const clean = (w: string) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");

/** A phrase must not start with one of these, so "the Changes" never becomes "Changes". */
const STOP_START = new Set(
  "a an the this that these those to of in on at for and or but with next it is my your".split(" "),
);
/** Nor end with one of these. Shorter list: "log in" and "sign up" must still match. */
const STOP_END = new Set("a an the to of and or this that my your".split(" "));

/** Word indexes already covered by an exact (case/space-insensitive) label match. */
function exactSpans(words: Word[], labels: LabelRef[]): Set<number> {
  const covered = new Set<number>();
  for (const lab of labels) {
    const nl = norm(lab.label);
    const n = lab.label.trim().split(/\s+/).length;
    for (let i = 0; i + n <= words.length; i++) {
      const slice = words.slice(i, i + n).map((w) => clean(w.w));
      if (slice.join(" ").toLowerCase() === lab.label.toLowerCase().trim() || norm(slice.join("")) === nl && n > 1) {
        for (let k = i; k < i + n; k++) covered.add(k);
      }
    }
  }
  return covered;
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[b.length];
}

export function normLevenshtein(a: string, b: string): number {
  const m = Math.max(a.length, b.length);
  return m === 0 ? 0 : levenshtein(a, b) / m;
}

/**
 * Fuzzy-match words and 2-word phrases (plus phrases as long as a label)
 * against on-screen labels. Skips exact matches. Best match per phrase.
 */
export function suggestLabelFixes(
  words: Word[],
  labels: LabelRef[],
  threshold = 0.34,
): LabelFix[] {
  const best = new Map<string, LabelFix>();
  const covered = exactSpans(words, labels);
  for (let i = 0; i < words.length; i++) {
    for (const lab of labels) {
      const labelTokens = lab.label.trim().split(/\s+/).length;
      for (const n of new Set([1, 2, labelTokens])) {
        if (n > 3 || i + n > words.length) continue;
        const slice = words.slice(i, i + n);
        // Skip phrases that touch words already matching a label exactly.
        if (slice.some((_, k) => covered.has(i + k))) continue;
        const parts = slice.map((w) => clean(w.w));
        if (n > 1 && (STOP_START.has(parts[0].toLowerCase()) || STOP_END.has(parts[n - 1].toLowerCase()))) continue;
        const from = parts.join(" ");
        const nf = norm(from);
        const nl = norm(lab.label);
        if (nf.length < 3 || nl.length < 3) continue;
        if (from.toLowerCase() === lab.label.toLowerCase()) continue;
        const score = normLevenshtein(nf, nl);
        if (score > threshold) continue;
        const key = `${i}:${n}`;
        const cur = best.get(key);
        if (!cur || score < cur.score) {
          best.set(key, { from, to: lab.label, id: lab.id, score, startMs: slice[0].startMs });
        }
      }
    }
  }
  // Drop overlapping lower-quality matches: keep best score per label, then unique "from".
  const sorted = [...best.values()].sort((a, b) => a.score - b.score || a.startMs - b.startMs);
  const seen = new Set<string>();
  const out: LabelFix[] = [];
  for (const f of sorted) {
    const k = `${f.from.toLowerCase()}=>${f.id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(f);
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}
