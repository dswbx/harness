import type { HarnessClient, SearchSettings, SemanticState } from "@harness/api";
import { errText } from "@harness/api";
import { Button, Switch } from "@harness/ui";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import {
   groupDigits,
   megabytes,
   percentOf,
   SEMANTIC_POLL_MS,
   semanticBusy,
} from "../command-overlay/semantic";

function Bar({ done, total }: { done: number; total: number }) {
   return (
      <div className="h-1.5 overflow-hidden rounded-full bg-muted">
         <div
            className="h-full bg-foreground/60 transition-[width]"
            style={{ width: `${percentOf(done, total)}%` }}
         />
      </div>
   );
}

/** After a save that turns it on, read the state again for this long while it still says Off or Failed. */
export const SAVE_GRACE_MS = 5000;

/**
 * "Semantic search" (v2): one switch, saved as the `search` app setting. On, the host downloads a helper and a
 * model once, then embeds the text; the line below shows how far (read every second while it changes, and for a
 * short time after a save turned it on). Failed: the error, Retry and "Remove downloads". Ready: "Remove
 * downloads".
 */
export function SemanticSearchSection({ client }: { client: HarnessClient }) {
   const [on, setOn] = useState<boolean | null>(null);
   const [state, setState] = useState<SemanticState | null>(null);
   const [error, setError] = useState<string | null>(null);
   const [busy, setBusy] = useState(false);
   const [removed, setRemoved] = useState(false);
   // When a save last turned it on (Retry too).
   const savedOn = useRef(0);
   // An empty query: no hits, only the states.
   const read = useCallback(
      () =>
         client.search({ query: "" }).then(
            (r) => setState(r.semantic ?? { type: "Off" }),
            (e) => setError(errText(e)),
         ),
      [client],
   );
   useEffect(() => {
      let live = true;
      client.getAppSetting("search").then(
         (v) => live && setOn((v as SearchSettings | null)?.semantic === true),
         (e) => live && setError(errText(e)),
      );
      void read();
      return () => {
         live = false;
      };
   }, [client, read]);
   useEffect(() => {
      // Just saved on, and the host has not started yet: the Off or Failed from before.
      const starting =
         on === true &&
         (state?.type === "Off" || state?.type === "Failed") &&
         Date.now() - savedOn.current < SAVE_GRACE_MS;
      if (!semanticBusy(state) && !starting) return;
      const t = setTimeout(() => void read(), SEMANTIC_POLL_MS);
      return () => clearTimeout(t);
   }, [state, read, on]);

   const save = async (semantic: boolean) => {
      const before = on;
      setOn(semantic);
      setError(null);
      setRemoved(false);
      setBusy(true);
      try {
         await client.setAppSetting("search", { semantic } satisfies SearchSettings);
         if (semantic) savedOn.current = Date.now();
         await read();
         return true;
      } catch (e) {
         setOn(before);
         setError(errText(e));
         return false;
      } finally {
         setBusy(false);
      }
   };

   const removeDownloads = async () => {
      // The host removes them only while semantic search is off.
      if (!(await save(false))) return;
      setBusy(true);
      try {
         await client.removeSemanticDownloads();
         setRemoved(true);
      } catch (e) {
         setError(errText(e));
      } finally {
         setBusy(false);
      }
   };

   return (
      <div className="grid gap-3 text-sm">
         <div className="flex items-start gap-4">
            <label htmlFor="semantic-search" className="grid flex-1 gap-1">
               <span className="font-medium">Semantic search</span>
               <span className="text-muted-foreground">
                  Finds messages by meaning, not only by exact words. Downloads a helper and a model
                  (about 140 MB) once. Runs only on this Mac.
               </span>
            </label>
            <Switch
               id="semantic-search"
               aria-label="Semantic search"
               checked={on === true}
               disabled={on === null || busy}
               onCheckedChange={(v) => void save(v)}
            />
         </div>
         {on && state && (
            <StateLine
               state={state}
               busy={busy}
               onCancel={() => void save(false)}
               onRetry={() => void save(true)}
               onRemove={() => void removeDownloads()}
            />
         )}
         {removed && !on && <span className="text-muted-foreground">Downloads removed.</span>}
         {error && (
            <span role="alert" className="select-text text-destructive">
               {error}
            </span>
         )}
      </div>
   );
}

/**
 * How far semantic search is, with the actions that fit: Cancel, Retry or Remove downloads (also when failed: a
 * broken download is removed and fetched again by the next turn on).
 */
function StateLine({
   state,
   busy,
   onCancel,
   onRetry,
   onRemove,
}: {
   state: SemanticState;
   busy: boolean;
   onCancel: () => void;
   onRetry: () => void;
   onRemove: () => void;
}) {
   const action = (label: string, onClick: () => void) => (
      <Button size="sm" variant="outline" disabled={busy} onClick={onClick}>
         {label}
      </Button>
   );
   const line = (text: string, button?: ReactNode) => (
      <div className="flex min-h-8 items-center gap-3">
         <span className="flex-1 tabular-nums text-muted-foreground">{text}</span>
         {button}
      </div>
   );
   switch (state.type) {
      case "Off":
         return line("Starting…");
      case "Downloading":
         return (
            <div className="grid gap-2">
               <Bar done={state.done} total={state.total} />
               {line(
                  `Downloading helper and model · ${megabytes(state.done)} / ${megabytes(state.total)} MB`,
                  action("Cancel", onCancel),
               )}
            </div>
         );
      case "Loading":
         return line("Loading model…");
      case "Embedding":
         return (
            <div className="grid gap-2">
               <Bar done={state.done} total={state.total} />
               {line(
                  `Embedding messages · ${groupDigits(state.done)} / ${groupDigits(state.total)}`,
               )}
            </div>
         );
      case "Ready":
         return line(
            "Ready. In ⌘K, Tab switches to Smart mode.",
            action("Remove downloads", onRemove),
         );
      case "Failed":
         return (
            <div className="flex min-h-8 items-center gap-3">
               <span role="alert" className="flex-1 select-text text-destructive">
                  {state.error}
               </span>
               {action("Retry", onRetry)}
               {action("Remove downloads", onRemove)}
            </div>
         );
   }
}
