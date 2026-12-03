import type { OverlayHit, Scope } from "./types";

/** Search hits for the overlay's query, and the Search Index's progress while it builds (null: ready). */
export type SearchResult = {
   hits: readonly OverlayHit[];
   indexing: { done: number; total: number } | null;
};

const NONE: SearchResult = { hits: [], indexing: null };

/**
 * The Search Index's hits for `query` in `scope` (ADR 0036). No hits yet: the search step replaces this body
 * with the `Search` Command (debounced, stale replies dropped, repeated while indexing). The overlay already
 * shows whatever it returns in its Results group and the indexing state in its footer.
 */
export function useSearch(_query: string, _scope: Scope): SearchResult {
   return NONE;
}
