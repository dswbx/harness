import type { CommandResult, SearchFilters, SearchScope } from "../generated";
import type { Transport } from "../transport/transport";
import { expectResult, run } from "./expect";

/** What `search` takes. Empty `scopes`: everything. `limit`: hits after collapse (core default 40). */
export type SearchQuery = {
   query: string;
   scopes?: SearchScope[];
   filters?: SearchFilters;
   limit?: number | null;
};

/** The core's answer to `Search`: hits best first, counts per kind, and whether the index is caught up. */
export type SearchResults = Omit<Extract<CommandResult, { type: "SearchResults" }>, "type">;

/** Full-text search across Sessions (ADR 0037). The core escapes the text: it is never FTS syntax. */
export const search = async (transport: Transport, q: SearchQuery): Promise<SearchResults> => {
   const r = await expectResult(
      transport,
      {
         type: "Search",
         query: q.query,
         scopes: q.scopes ?? [],
         filters: q.filters ?? {},
         limit: q.limit ?? null,
      },
      "SearchResults",
   );
   return { hits: r.hits, counts: r.counts, index: r.index };
};

/** Drops the Search Index and builds it again in the background; search keeps working meanwhile. */
export const rebuildSearchIndex = (transport: Transport): Promise<void> =>
   run(transport, { type: "RebuildSearchIndex" });
