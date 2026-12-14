import { codec, type Stored, storedValue } from "@harness/api";
import { isComment } from "../doc/comment";
import type { CanvasDoc, CommentElement } from "../doc/schema";

// The comments panel (ADR 0049): the board's comments, searched by their text. Pure parts here, for
// tests.

export type CommentFilter = "open" | "resolved" | "all";

export const COMMENT_FILTERS: readonly { id: CommentFilter; label: string }[] = [
   { id: "open", label: "Open" },
   { id: "resolved", label: "Resolved" },
   { id: "all", label: "All" },
];

/** When a comment last changed: its newest message (or edit). */
export const lastActivity = (c: CommentElement) =>
   Math.max(c.createdAt ?? 0, ...c.messages.map((m) => Math.max(m.at, m.edited ?? 0)));

const inFilter = (c: CommentElement, filter: CommentFilter) =>
   filter === "all" || c.resolved === (filter === "resolved");

/** Whether one of the comment's messages has `query` (case-insensitive; an empty query matches all). */
export function commentMatches(c: CommentElement, query: string): boolean {
   const q = query.trim().toLowerCase();
   return !q || c.messages.some((m) => m.text.toLowerCase().includes(q));
}

/** The panel's rows: the comments in `filter` that match `query`, the last active first. */
export function commentList(
   doc: CanvasDoc,
   filter: CommentFilter,
   query: string,
): CommentElement[] {
   return doc.elements
      .filter(isComment)
      .filter((c) => inFilter(c, filter) && commentMatches(c, query))
      .map((c, z) => ({ c, z, at: lastActivity(c) }))
      .sort((a, b) => b.at - a.at || b.z - a.z)
      .map(({ c }) => c);
}

/** How many comments are open (the panel button's count). */
export const openCount = (doc: CanvasDoc) =>
   doc.elements.reduce((n, e) => n + (isComment(e) && !e.resolved ? 1 : 0), 0);

/** The comments panel's state kept per Session: open or not, and the filter. */
export type CommentsPrefs = { open: boolean; filter: CommentFilter };

export const DEFAULT_COMMENTS: CommentsPrefs = { open: false, filter: "open" };

const FILTER_IDS = new Set<string>(COMMENT_FILTERS.map((f) => f.id));

const isPrefs = (v: unknown): v is CommentsPrefs => {
   const p = v as Partial<CommentsPrefs> | null;
   return (
      typeof p === "object" &&
      p !== null &&
      typeof p.open === "boolean" &&
      typeof p.filter === "string" &&
      FILTER_IDS.has(p.filter)
   );
};

/** The stored text to the panel's state: missing or bad data reads as the default. */
export const parseCommentsPrefs = codec.json(isPrefs, DEFAULT_COMMENTS);

const stores = new Map<string, Stored<CommentsPrefs>>();

/** The Session's comments panel state (per window). Bad or missing data reads as the default. */
export function commentsStore(sessionId: string): Stored<CommentsPrefs> {
   let s = stores.get(sessionId);
   if (!s) {
      s = storedValue<CommentsPrefs>({
         key: `harness.canvas.comments.${sessionId}`,
         scope: { session: sessionId },
         parse: parseCommentsPrefs,
         sync: false,
      });
      stores.set(sessionId, s);
   }
   return s;
}
