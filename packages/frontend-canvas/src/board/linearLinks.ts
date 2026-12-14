import { isLinearUrl, issueKeyOfUrl, type LinearIssue, type LinearIssueRef } from "@harness/api";
import type { CanvasDoc } from "../doc/schema";

// Linear relation lines (ADR 0045): drawn from the cached issues of Linear link elements, not saved
// in the board. A parent -> sub-issue line, and a blocker -> blocked line, when both issues have a
// link on the board. Read only: they are not Dependency Lines (no toolbar, no selection). An issue
// with two links (pasted twice) gets its lines at its first one.

/** `sub_issue`: parent -> sub-issue. `blocks`: blocker -> blocked. */
export type LinearLineKind = "sub_issue" | "blocks";

/** A line between two Linear links (`from`, `to`: element ids). `id` never clashes with an element id. */
export type LinearLine = { id: string; from: string; to: string; kind: LinearLineKind };

/** A cached issue by its upper-case key; undefined when it is not found in the cache. */
export type IssueOf = (key: string) => LinearIssue | undefined;

/** Edge id prefix: never an element id, and never a Dependency Line's (`dep:`). */
const PREFIX = "lin:";

/** Whether an edge id is a Linear relation line's. */
export const isLinearLine = (id: string) => id.startsWith(PREFIX);

const keyOf = (ref: Pick<LinearIssueRef, "identifier">) => ref.identifier.toUpperCase();

// Docs are immutable snapshots (the store makes a new one per change), so the result is kept per doc.
// Callers must not change the returned map.
const cache = new WeakMap<CanvasDoc, Map<string, string>>();

/** The first Linear link element of each issue on the board, by upper-case issue key. */
export function linksByIssue(doc: CanvasDoc): Map<string, string> {
   const hit = cache.get(doc);
   if (hit) return hit;
   const links = new Map<string, string>();
   for (const e of doc.elements) {
      if (e.type !== "link" || !isLinearUrl(e.url)) continue;
      const key = issueKeyOfUrl(e.url)?.toUpperCase();
      if (key && !links.has(key)) links.set(key, e.id);
   }
   cache.set(doc, links);
   return links;
}

/**
 * The relation lines of the board, built from both sides (an issue's `parent`, `children`,
 * `blocks`, `blocked_by`), each once. In link order.
 */
export function linearEdges(doc: CanvasDoc, issueOf: IssueOf): LinearLine[] {
   const links = linksByIssue(doc);
   const lines: LinearLine[] = [];
   const seen = new Set<string>();
   const add = (a: string, b: string, kind: LinearLineKind) => {
      const from = links.get(a);
      const to = links.get(b);
      const id = `${PREFIX}${kind}:${a}>${b}`;
      if (!from || !to || a === b || seen.has(id)) return;
      seen.add(id);
      lines.push({ id, from, to, kind });
   };
   for (const key of links.keys()) {
      const issue = issueOf(key);
      if (!issue) continue;
      if (issue.parent) add(keyOf(issue.parent), key, "sub_issue");
      for (const c of issue.children ?? []) add(key, keyOf(c), "sub_issue");
      for (const b of issue.blocks ?? []) add(key, keyOf(b), "blocks");
      for (const b of issue.blocked_by ?? []) add(keyOf(b), key, "blocks");
   }
   return lines;
}

/**
 * The related issues of `issue` that have no Linear link on the board: `left` its parent and its
 * blockers, `right` its sub-issues. Not the issues it blocks (as task cards: only what it waits
 * on, and the hierarchy). Each key once.
 */
export function relatedNotOnBoard(
   doc: CanvasDoc,
   issue: LinearIssue,
): { left: LinearIssueRef[]; right: LinearIssueRef[] } {
   const links = linksByIssue(doc);
   const seen = new Set([keyOf(issue)]);
   const pick = (refs: readonly LinearIssueRef[]) =>
      refs.filter((r) => {
         const key = keyOf(r);
         if (seen.has(key) || links.has(key)) return false;
         seen.add(key);
         return true;
      });
   const left = pick([...(issue.parent ? [issue.parent] : []), ...(issue.blocked_by ?? [])]);
   return { left, right: pick(issue.children ?? []) };
}
