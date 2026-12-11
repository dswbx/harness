// Linear issues for issue references, looked up in batches and cached like the Host does (`linear/issues.rs`).

import ttls from "../../testdata/linear-ttl.json";
import type { SessionApi } from "../client/client";
import type { LinearIssue, LinearIssueEntry } from "../generated";

/** `missing`: no such issue. `no_access`: the key cannot see it. `unavailable`: no key (auth_required) or the lookup
 * failed (offline); shown as plain text, retried later. */
export type IssueEntry =
   | { status: "loading" }
   | { status: "found"; issue: LinearIssue }
   | { status: "missing" }
   | { status: "no_access" }
   | { status: "unavailable" };

export type IssueStore = {
   /** The cached entry; never fetches (a stable object until it changes, for `useSyncExternalStore`). */
   peek(key: string): IssueEntry;
   /** Queues a lookup when the entry is absent or expired; lookups within `delay` go out as one batch. */
   request(key: string): void;
   /** Also called when a cached entry expires (one timer for the earliest): ask again then. */
   subscribe(listener: () => void): () => void;
   /** Caches issues found elsewhere (search results) as found. */
   seed(issues: LinearIssue[]): void;
   /** Drops every cached entry and pending lookup (the key or settings changed: call on `LinearChanged`); replies to
    * lookups sent before are ignored. Listeners re-request: `version` changes, so ask again when it does. */
   clear(): void;
   /** Bumped by `clear`; a stable number until then (for `useSyncExternalStore`). */
   version(): number;
};

const SEC = 1000;
/** TTLs of the Host cache, shared through `testdata/linear-ttl.json` (see `linear/issues.rs`). */
export function issueTtl(issue: LinearIssue | null): number {
   if (!issue) return ttls.missingSecs * SEC;
   const t = issue.state.type;
   return (t === "completed" || t === "canceled" ? ttls.doneSecs : ttls.openSecs) * SEC;
}
/** Keys per `lookupIssues` call. */
export const ISSUE_BATCH = 25;
const MAX_BACKOFF = 60_000;
const LOADING: IssueEntry = { status: "loading" };
const UNAVAILABLE: IssueEntry = { status: "unavailable" };
const MISSING: IssueEntry = { status: "missing" };
const NO_ACCESS: IssueEntry = { status: "no_access" };

const norm = (key: string) => key.toUpperCase();

export function createIssueStore(
   api: Pick<SessionApi, "lookupIssues">,
   { delay = 30, now = Date.now }: { delay?: number; now?: () => number } = {},
): IssueStore {
   const cache = new Map<string, { entry: IssueEntry; expires: number }>();
   const queued = new Set<string>();
   /** Queued or being looked up. */
   const inflight = new Set<string>();
   const listeners = new Set<() => void>();
   let scheduled = false;
   let failures = 0;
   /** Wakes listeners when the earliest entry expires, so a failed key is retried and a found one refreshed. */
   let wake: ReturnType<typeof setTimeout> | undefined;
   /** Bumped by `clear`: a reply to a lookup of an older generation is dropped. */
   let gen = 0;

   const notify = () => {
      arm();
      listeners.forEach((l) => l());
   };
   function arm() {
      clearTimeout(wake);
      const t = now();
      let next = Number.POSITIVE_INFINITY;
      for (const { expires } of cache.values()) if (expires > t && expires < next) next = expires;
      if (next !== Number.POSITIVE_INFINITY) wake = setTimeout(notify, next - t);
   }
   const set = (id: string, entry: IssueEntry, ttl: number) =>
      cache.set(id, { entry, expires: now() + ttl });

   /** `round`: the flush this batch belongs to; its batches share one backoff step. */
   async function lookup(ids: string[], round: { backoff: number }) {
      const mine = gen;
      try {
         const entries: LinearIssueEntry[] = await api.lookupIssues(ids);
         if (mine !== gen) return;
         failures = 0;
         ids.forEach((id, i) => {
            const e = entries[i];
            if (e?.status === "found")
               set(id, { status: "found", issue: e.issue }, issueTtl(e.issue));
            else if (e?.status === "no_access") set(id, NO_ACCESS, issueTtl(null));
            else set(id, MISSING, issueTtl(null));
         });
      } catch {
         if (mine !== gen) return;
         // Retry soon, backing off to a minute; an issue already shown stays shown. No key: the same backoff.
         // One step per flush, however many of its batches fail.
         round.backoff ||= Math.min(MAX_BACKOFF, 5_000 * 2 ** failures++);
         const backoff = round.backoff;
         for (const id of ids) {
            const old = cache.get(id)?.entry;
            set(id, old?.status === "found" ? old : UNAVAILABLE, backoff);
         }
      } finally {
         if (mine === gen) {
            ids.forEach((id) => inflight.delete(id));
            notify();
         }
      }
   }

   function flush() {
      scheduled = false;
      const ids = [...queued];
      queued.clear();
      const round = { backoff: 0 };
      for (let i = 0; i < ids.length; i += ISSUE_BATCH)
         void lookup(ids.slice(i, i + ISSUE_BATCH), round);
   }

   return {
      peek: (key) => cache.get(norm(key))?.entry ?? LOADING,
      request(key) {
         const id = norm(key);
         const hit = cache.get(id);
         if ((hit && hit.expires > now()) || inflight.has(id)) return;
         queued.add(id);
         inflight.add(id);
         if (!scheduled) {
            scheduled = true;
            setTimeout(flush, delay);
         }
      },
      subscribe(listener) {
         listeners.add(listener);
         return () => void listeners.delete(listener);
      },
      clear() {
         gen++;
         cache.clear();
         queued.clear();
         inflight.clear();
         failures = 0;
         notify();
      },
      version: () => gen,
      seed(issues) {
         if (!issues.length) return;
         for (const issue of issues)
            set(norm(issue.identifier), { status: "found", issue }, issueTtl(issue));
         notify();
      },
   };
}

/** Issue search results per query, for the prompt's `#` menu. An empty query: the user's open issues. */
export type IssueSearch = {
   /** Cached results, if fresh. */
   peek(query: string | null): LinearIssue[] | undefined;
   /** Cached or fetched results; a failed search is not cached. Fetched issues seed `store`. */
   get(query: string | null): Promise<LinearIssue[]>;
   /** Drops cached results; a search sent before is neither cached nor seeded. Call with `IssueStore.clear`. */
   clear(): void;
};

export function createIssueSearch(
   api: Pick<SessionApi, "searchIssues">,
   store: Pick<IssueStore, "seed">,
   { ttl = 60_000, now = Date.now }: { ttl?: number; now?: () => number } = {},
): IssueSearch {
   const cache = new Map<string, { issues: LinearIssue[]; expires: number }>();
   const inflight = new Map<string, Promise<LinearIssue[]>>();
   let gen = 0;
   const id = (query: string | null) => query?.trim().toLowerCase() ?? "";
   const peek = (query: string | null) => {
      const hit = cache.get(id(query));
      return hit && hit.expires > now() ? hit.issues : undefined;
   };
   return {
      peek,
      get(query) {
         const cached = peek(query);
         if (cached) return Promise.resolve(cached);
         const k = id(query);
         let p = inflight.get(k);
         if (!p) {
            const mine = gen;
            p = api
               .searchIssues(query?.trim() || null)
               .then((issues) => {
                  if (mine === gen) {
                     cache.set(k, { issues, expires: now() + ttl });
                     store.seed(issues);
                  }
                  return issues;
               })
               .finally(() => mine === gen && inflight.delete(k));
            inflight.set(k, p);
         }
         return p;
      },
      clear() {
         gen++;
         cache.clear();
         inflight.clear();
      },
   };
}
