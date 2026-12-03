import type { HarnessClient, IndexState } from "@harness/api";
import { Button } from "@harness/ui";
import { useCallback, useEffect, useState } from "react";

/** While the index builds, read its state again this often. */
const POLL_MS = 1000;

/**
 * The Search Index's state and a "Rebuild search index" button (ADR 0037). The index is a cache of the Session
 * Logs: a rebuild drops it and builds it again in the background, and search keeps working meanwhile.
 */
export function SearchIndexSection({ client }: { client: HarnessClient }) {
   const [state, setState] = useState<IndexState | null>(null);
   const [error, setError] = useState<string | null>(null);
   const [busy, setBusy] = useState(false);
   // An empty query: no hits, only the state.
   const read = useCallback(
      () =>
         client.search({ query: "" }).then(
            (r) => setState(r.index),
            (e) => setError(String(e)),
         ),
      [client],
   );
   useEffect(() => {
      void read();
   }, [read]);
   useEffect(() => {
      if (state?.type !== "Indexing") return;
      const t = setTimeout(() => void read(), POLL_MS);
      return () => clearTimeout(t);
   }, [state, read]);

   const rebuild = () => {
      setBusy(true);
      setError(null);
      client
         .rebuildSearchIndex()
         .then(read, (e) => setError(String(e)))
         .finally(() => setBusy(false));
   };

   return (
      <div className="grid gap-2 text-sm">
         <h3 className="font-medium">Search index</h3>
         <p className="text-muted-foreground">
            ⌘K searches Sessions, messages, panels and live Terminal output. The index is built from
            your Session Logs; rebuild it if search misses something.
         </p>
         <div className="flex flex-wrap items-center gap-3">
            <Button size="sm" variant="outline" disabled={busy} onClick={rebuild}>
               {busy ? "Rebuilding…" : "Rebuild search index"}
            </Button>
            <span className="tabular-nums text-muted-foreground">
               {state === null
                  ? "…"
                  : state.type === "Ready"
                    ? "Up to date."
                    : `Indexing ${state.done}/${state.total}…`}
            </span>
            {error && (
               <span role="alert" className="w-full text-destructive">
                  {error}
               </span>
            )}
         </div>
      </div>
   );
}
