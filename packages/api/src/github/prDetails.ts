// PR details for a PR preview, fetched when a preview opens and kept a short while per PR.

import type { SessionApi } from "../client/client";
import type { PrDetails, PrRefKey } from "../generated";
import { prKey } from "./prRefs";

/** `missing`: no such PR. `unavailable`: the fetch failed (no `gh`, offline); tried again on the next request. */
export type PrDetailsEntry =
   | { status: "loading" }
   | { status: "found"; details: PrDetails }
   | { status: "missing" }
   | { status: "unavailable" };

export type PrDetailsStore = {
   /** The cached entry; never fetches (a stable object until it changes, for `useSyncExternalStore`). */
   peek(key: PrRefKey): PrDetailsEntry;
   /** Fetches when the entry is absent, failed or older than the TTL; a fetch in flight is not repeated. */
   request(key: PrRefKey): void;
   subscribe(listener: () => void): () => void;
};

/** As long as the core caches them (`DETAILS_TTL` in `crates/harness-core/src/github/refs.rs`). */
export const PR_DETAILS_TTL = 60_000;
const LOADING: PrDetailsEntry = { status: "loading" };
const MISSING: PrDetailsEntry = { status: "missing" };
const UNAVAILABLE: PrDetailsEntry = { status: "unavailable" };

export function createPrDetailsStore(
   api: Pick<SessionApi, "prDetails">,
   { ttl = PR_DETAILS_TTL, now = Date.now }: { ttl?: number; now?: () => number } = {},
): PrDetailsStore {
   const cache = new Map<string, { entry: PrDetailsEntry; at: number }>();
   const inflight = new Set<string>();
   const listeners = new Set<() => void>();
   const notify = () => listeners.forEach((l) => l());
   return {
      peek: (key) => cache.get(prKey(key))?.entry ?? LOADING,
      request(key) {
         const id = prKey(key);
         const hit = cache.get(id);
         if (inflight.has(id)) return;
         if (hit && hit.entry.status !== "unavailable" && now() - hit.at < ttl) return;
         inflight.add(id);
         api.prDetails(key)
            .then(
               (details) => {
                  const entry: PrDetailsEntry = details ? { status: "found", details } : MISSING;
                  cache.set(id, { entry, at: now() });
               },
               () => {
                  // Details shown before stay shown.
                  const old = cache.get(id);
                  if (old?.entry.status !== "found")
                     cache.set(id, { entry: UNAVAILABLE, at: now() });
               },
            )
            .finally(() => {
               inflight.delete(id);
               notify();
            });
      },
      subscribe(listener) {
         listeners.add(listener);
         return () => void listeners.delete(listener);
      },
   };
}
