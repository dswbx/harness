// The "Linear issues" section of the prompt's `#` menu: what a `#` token asks for, the debounced search, one row.
import { formatAge, formatDateTime, type LinearIssue } from "@harness/api";
import { cn, Tooltip } from "@harness/ui";
import { useEffect, useState } from "react";
import { useNow } from "../lib/time";
import type { IssueRefs } from "./issueRefs";
import { IssueStateIcon, issueStateVisual } from "./issueState";

/** How long typing pauses before an issue search goes out. */
export const ISSUE_SEARCH_DELAY = 150;

/** The issue search a `#` token asks for: the text after a leading `#` (empty: the user's open issues); null for a
 * token that does not start with `#` (`owner/repo#2` is a PR). */
export function issueMenuQuery(token: string): string | null {
   return token.startsWith("#") ? token.slice(1) : null;
}

/** `loading`: the rows are older than the query (or none yet). */
export type IssueMenu = { query: string; issues: LinearIssue[]; loading: boolean };

/**
 * The issue section for `token` (the `#` token at the caret): `search.get` after a typing pause (cached results at
 * once); an empty query lists the user's open assigned issues. While a search runs, the last rows stay. Null for no
 * section: not connected, no `#` token, nothing found, or the search failed.
 */
export function useIssueMenu(token: string | null, refs: IssueRefs | null): IssueMenu | null {
   const query = token !== null && refs?.connected ? issueMenuQuery(token) : null;
   const search = refs?.search;
   const [res, setRes] = useState<{ query: string; issues: LinearIssue[] | null } | null>(null);
   useEffect(() => {
      if (!search || query === null) return;
      // A slower older search must not overwrite the result of a newer one.
      let live = true;
      const done = (issues: LinearIssue[] | null) => {
         if (live) setRes({ query, issues });
      };
      const cached = search.peek(query || null);
      if (cached) {
         done(cached);
         return () => void (live = false);
      }
      const t = setTimeout(
         () => search.get(query || null).then(done, () => done(null)),
         ISSUE_SEARCH_DELAY,
      );
      return () => {
         live = false;
         clearTimeout(t);
      };
   }, [search, query]);
   if (query === null) return null;
   const current = res?.query === query;
   if (current && !res.issues?.length) return null;
   return { query, issues: res?.issues ?? [], loading: !current };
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
