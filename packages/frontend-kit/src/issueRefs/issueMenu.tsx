// The prompt's issue menu: opens on a typed `PREFIX-` (a configured team key); what the token asks for, the debounced
// searches, one row.
import { formatAge, formatDateTime, type IssueSearch, type LinearIssue } from "@harness/api";
import { cn, Tooltip } from "@harness/ui";
import { useEffect, useState } from "react";
import { useNow } from "../lib/time";
import type { IssueRefs } from "./issueRefs";
import { IssueStateIcon, issueStateVisual } from "./issueState";

/** How long typing pauses before an issue search goes out. */
export const ISSUE_SEARCH_DELAY = 150;

/** What a caret token asks the issue menu for: `prefix` (as typed, upper case), `query` (after the dash). */
export type IssueMenuQuery = { prefix: string; query: string };

/**
 * The issue menu a caret token asks for: `PREFIX-` and word characters, where `PREFIX` is one of `prefixes` typed in
 * upper case (as the key grammar). The caret token starts at a word boundary (start, whitespace or `(`). Null for any
 * other token (`har-`, `OPS-` when not configured, `HAR-1.`).
 */
export function issueMenuQuery(token: string, prefixes: readonly string[]): IssueMenuQuery | null {
   const m = /^([A-Z][A-Z0-9_]*)-(\w*)$/.exec(token);
   if (!m || !prefixes.some((p) => p.trim().toUpperCase() === m[1])) return null;
   return { prefix: m[1]!, query: m[2]! };
}

const isNumber = (query: string) => /^\d+$/.test(query);

/**
 * The searches a query needs. Empty or a number: the team's rows (the user's open assigned issues, then a search for
 * the prefix); a number also looks up `PREFIX-N` (the core looks a key-like query up). Text: a search for it.
 */
export function issueMenuSearches({ prefix, query }: IssueMenuQuery): (string | null)[] {
   if (!query) return [null, prefix];
   if (isNumber(query)) return [`${prefix}-${query}`, null, prefix];
   return [query];
}

/** The rows from the results of `issueMenuSearches`, in that order: the team's issues only (a number: those whose
 * key starts with `PREFIX-N`), each once. */
export function issueMenuRows({ prefix, query }: IssueMenuQuery, results: LinearIssue[][]) {
   const head = `${prefix}-${isNumber(query) ? query : ""}`;
   const seen = new Set<string>();
   return results.flat().filter((i) => {
      const key = i.identifier.toUpperCase();
      if (!key.startsWith(head) || seen.has(key)) return false;
      seen.add(key);
      return true;
   });
}

/** `loading`: the rows are older than the query (or none yet). */
export type IssueMenu = IssueMenuQuery & { issues: LinearIssue[]; loading: boolean };

const peekAll = (search: IssueSearch, qs: (string | null)[]) => {
   const hits = qs.map((q) => search.peek(q));
   return hits.every((h) => h !== undefined) ? (hits as LinearIssue[][]) : null;
};

/**
 * The issue menu for `token` (the caret token): only while Linear is connected and for a configured prefix. Rows from
 * `issueMenuSearches` (all cached: at once, else after a typing pause; a failed search adds no rows). While a search
 * runs, the last rows that still fit stay. Null for no menu: no such token, or nothing found.
 */
export function useIssueMenu(token: string | null, refs: IssueRefs | null): IssueMenu | null {
   const q = token !== null && refs?.connected ? issueMenuQuery(token, refs.prefixes) : null;
   const search = refs?.search;
   const prefix = q?.prefix ?? null;
   const query = q?.query ?? "";
   const want = prefix === null ? null : `${prefix}-${query}`;
   const [res, setRes] = useState<{ want: string; issues: LinearIssue[] } | null>(null);
   useEffect(() => {
      if (!search || prefix === null || want === null) return;
      const at = { prefix, query };
      const qs = issueMenuSearches(at);
      // A slower older search must not overwrite the result of a newer one.
      let live = true;
      const done = (results: LinearIssue[][]) => {
         if (live) setRes({ want, issues: issueMenuRows(at, results) });
      };
      const cached = peekAll(search, qs);
      if (cached) {
         done(cached);
         return () => void (live = false);
      }
      const t = setTimeout(
         () =>
            void Promise.all(
               qs.map((s) => search.peek(s) ?? search.get(s).catch((): LinearIssue[] => [])),
            ).then(done),
         ISSUE_SEARCH_DELAY,
      );
      return () => {
         live = false;
         clearTimeout(t);
      };
   }, [search, prefix, query, want]);
   if (!q) return null;
   const current = res?.want === want;
   if (current && !res.issues.length) return null;
   // Older rows narrow to the new query at once (`HAR-4` to `HAR-48`).
   const issues = current ? res.issues : res ? issueMenuRows(q, [res.issues]) : [];
   return { ...q, issues, loading: !current };
}

/** One issue row: state icon, key, title, age. */
export function IssueMenuRow({ issue }: { issue: LinearIssue }) {
   const now = useNow();
   const v = issueStateVisual(issue.state);
   const at = Date.parse(issue.updated_at);
   return (
      <>
         <IssueStateIcon kind={v.kind} className={cn("size-4", v.fg)} label={issue.state.name} />
         <span className="shrink-0 font-mono text-[13px]">{issue.identifier}</span>
         <span className="min-w-0 truncate">{issue.title}</span>
         <Tooltip content={formatDateTime(at)}>
            <span className="ml-auto shrink-0 pl-2 text-xs text-muted-foreground">
               {formatAge(at, now)}
            </span>
         </Tooltip>
      </>
   );
}
