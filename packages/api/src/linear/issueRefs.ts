// Finds Linear issue references in text: URLs always, bare keys only for the configured team prefixes.
import { issueKeyRe, LINEAR_URL } from "./issueGrammar";

export type IssueRef = {
   start: number;
   end: number;
   /** The issue key, upper case: `HAR-12`. */
   key: string;
   /** Set when the ref is a Linear URL. */
   url?: string;
   /** The workspace in the URL (`harness` in `linear.app/harness/...`). */
   workspace?: string;
};

/** Refs in `text` in order, without overlaps. */
export function findIssueRefs(text: string, prefixes: readonly string[]): IssueRef[] {
   const refs: IssueRef[] = [];
   const url = new RegExp(LINEAR_URL, "gi");
   for (const m of text.matchAll(url)) {
      const start = m.index ?? 0;
      const raw = m[0];
      // `HAR-1x` is no ref.
      if (/\w/.test(text[start + raw.length] ?? "")) continue;
      if (start > 0 && !/[\s(]/.test(text[start - 1] ?? "")) continue;
      refs.push({
         start,
         end: start + raw.length,
         key: (m[2] ?? "").toUpperCase(),
         url: raw,
         workspace: m[1],
      });
   }
   for (const m of text.matchAll(issueKeyRe(prefixes))) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      if (refs.some((r) => start < r.end && end > r.start)) continue;
      refs.push({ start, end, key: m[1] ?? m[0] });
   }
   return refs.sort((a, b) => a.start - b.start);
}

const ISSUE_URL = new RegExp(`^${LINEAR_URL}(?=[/?#]|$)`, "i");

/** The upper-case issue key of a Linear issue URL; null for anything else. */
export function issueKeyOfUrl(url: string): string | null {
   const m = ISSUE_URL.exec(url.trim());
   return m?.[2] ? m[2].toUpperCase() : null;
}

/** Whether the URL is a Linear issue URL. */
export const isLinearUrl = (url: string): boolean => issueKeyOfUrl(url) !== null;
