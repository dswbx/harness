import type { HarnessClient, SearchHit, SearchScope } from "@harness/api";
import { useEffect, useRef, useState } from "react";
import type { HitKind, OverlayHit, Scope } from "./types";

/** Search hits for the overlay's query, and the Search Index's progress while it builds (null: ready). */
export type SearchResult = {
   hits: readonly OverlayHit[];
   indexing: { done: number; total: number } | null;
};

export type SearchOptions = {
   /** The folder of the Session in view: its hits rank a little higher. */
   currentFolder?: string | null;
   /** Only this Session's hits, not collapsed (a row's "+N more" expanded). */
   sessionId?: string | null;
};

/** Wait after the last keystroke before asking the core. */
export const DEBOUNCE_MS = 80;
/** While the index builds, ask again this often. */
export const INDEXING_POLL_MS = 1000;

const NONE: SearchResult = { hits: [], indexing: null };

/** The core scopes a prefix searches; null: no search (Commands are matched in the Frontend). */
export function scopesOf(scope: Scope): SearchScope[] | null {
   switch (scope) {
      case "all":
         return [];
      case "messages":
         return ["messages"];
      case "panels":
         return ["panels"];
      case "sessions":
         return ["sessions"];
      case "commands":
         return null;
   }
}

/** The core's hit as the overlay shows and opens it. A live hit opens the panel that shows its buffer. */
export function toOverlayHit(h: SearchHit): OverlayHit {
   const kind: HitKind = h.kind === "app_log" ? "app" : h.kind;
   const panel =
      h.live?.type === "Terminal"
         ? "terminal"
         : h.live?.type === "App"
           ? `app:${h.live.app_id}`
           : null;
   return {
      kind,
      sessionId: h.session_id,
      threadId: h.thread_id,
      seq: h.seq,
      path: h.path,
      panel,
      title: h.title,
      snippet: h.snippet,
      titleRanges: h.title_ranges,
      snippetRanges: h.snippet_ranges,
      tsMs: h.ts_ms,
      match: h.match,
      moreInSession: h.more_in_session,
   };
}

/**
 * `main` with the hits of Session `sessionId` replaced by `expanded` (that Session's own search), where its
 * first hit was. Nothing expanded, or its hits not back yet: `main` as it is.
 */
export function mergeExpanded(
   main: readonly OverlayHit[],
   expanded: readonly OverlayHit[],
   sessionId: string | null,
): readonly OverlayHit[] {
   if (!sessionId || expanded.length === 0) return main;
   const at = main.findIndex((h) => h.sessionId === sessionId);
   const rest = main.filter((h) => h.sessionId !== sessionId);
   const open = expanded.map((h) => ({ ...h, moreInSession: 0 }));
   const i =
      at < 0 ? rest.length : main.slice(0, at).filter((h) => h.sessionId !== sessionId).length;
   return [...rest.slice(0, i), ...open, ...rest.slice(i)];
}

/**
 * The Search Index's hits for `query` in `scope` (ADR 0036): asks 80 ms after the last change, keeps only the
 * reply to the latest request (an older one that comes back late is dropped), and asks again every second
 * while the index builds. No query, or a scope the index does not answer: no hits.
 */
export function useSearch(
   client: Pick<HarnessClient, "search">,
   query: string,
   scope: Scope,
   opts: SearchOptions = {},
): SearchResult {
   const [result, setResult] = useState<SearchResult>(NONE);
   const latest = useRef(0);
   const { currentFolder = null, sessionId = null } = opts;
   useEffect(() => {
      const id = ++latest.current;
      const scopes = scopesOf(scope);
      if (scopes === null || !query.trim()) {
         setResult(NONE);
         return;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const ask = () => {
         client
            .search({
               query,
               scopes,
               filters: { current_folder: currentFolder, session_id: sessionId },
            })
            .then(
               (r) => {
                  if (latest.current !== id) return;
                  const indexing =
                     r.index.type === "Indexing"
                        ? { done: r.index.done, total: r.index.total }
                        : null;
                  setResult({ hits: r.hits.map(toOverlayHit), indexing });
                  if (indexing) timer = setTimeout(ask, INDEXING_POLL_MS);
               },
               () => {},
            );
      };
      timer = setTimeout(ask, DEBOUNCE_MS);
      return () => {
         clearTimeout(timer);
         // A reply still on its way belongs to this request: drop it.
         if (latest.current === id) latest.current++;
      };
   }, [client, query, scope, currentFolder, sessionId]);
   return result;
}
