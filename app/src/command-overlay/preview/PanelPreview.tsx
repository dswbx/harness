import type { HarnessClient } from "@harness/api";
import { cn } from "@harness/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { Highlighted, termRanges } from "../highlight";
import type { OverlayHit } from "../types";

/** Lines a preview shows at most. */
const MAX_LINES = 400;

type State = { content: string } | { error: string } | null;

/** A panel file hit: its current text (the index may lag), lines with a match outlined. */
export function PanelPreview({
   hit,
   client,
   query,
   sessionTitle,
}: {
   hit: OverlayHit;
   client: HarnessClient;
   query: string;
   sessionTitle: string | null;
}) {
   const [state, setState] = useState<State>(null);
   const first = useRef<HTMLDivElement>(null);
   const { sessionId, path } = hit;
   useEffect(() => {
      if (!sessionId || !path) return;
      let live = true;
      setState(null);
      client
         .sessionApi(sessionId)
         .panelSourceRead(path)
         .then(
            (r) => live && setState({ content: r.content }),
            (e) => live && setState({ error: String(e) }),
         );
      return () => {
         live = false;
      };
   }, [client, sessionId, path]);
   const lines = useMemo(
      () => (state && "content" in state ? state.content.split("\n").slice(0, MAX_LINES) : null),
      [state],
   );
   useEffect(() => {
      if (lines) first.current?.scrollIntoView({ block: "center" });
   }, [lines]);

   let firstHit = true;
   return (
      <div className="flex flex-col gap-3">
         <div className="flex flex-col gap-0.5">
            <h3 className="select-text font-mono text-sm font-semibold">{path}</h3>
            {sessionTitle && <p className="text-xs text-muted-foreground">{sessionTitle}</p>}
         </div>
         {state === null && <p className="text-sm text-muted-foreground">Loading…</p>}
         {state && "error" in state && (
            <p className="select-text text-sm text-destructive">
               Could not read the panel: {state.error}
            </p>
         )}
         {lines && (
            <div className="select-text rounded-md border bg-background p-2 font-mono text-xs leading-5">
               {lines.map((line, i) => {
                  const ranges = termRanges(line, query);
                  const isHit = ranges.length > 0;
                  const ref = isHit && firstHit ? first : undefined;
                  if (isHit) firstHit = false;
                  return (
                     <div
                        // biome-ignore lint/suspicious/noArrayIndexKey: lines of one file, in order.
                        key={i}
                        ref={ref}
                        className={cn(
                           "min-h-5 whitespace-pre-wrap break-words rounded-sm px-1",
                           isHit && "bg-sky-400/10 ring-1 ring-sky-500/60",
                        )}
                     >
                        <Highlighted text={line} ranges={ranges} />
                     </div>
                  );
               })}
            </div>
         )}
      </div>
   );
}
