import type { HarnessClient, PanelPreviewProps } from "@harness/api";
import { cn, ToggleGroup, ToggleGroupItem } from "@harness/ui";
import { type ComponentType, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { Highlighted, termRanges, useQueryHighlight } from "../highlight";
import type { OverlayHit } from "../types";

/** Lines a preview shows at most. */
const MAX_LINES = 400;

type State = { content: string } | { error: string } | null;
type Mode = "rendered" | "source";

/** The last mode picked, for the next panel previewed while the app runs. */
let lastMode: Mode = "rendered";

/** Changes each time the DOM under `box` changes while `on`: content that loads after mount. */
function useDomVersion(box: RefObject<HTMLElement | null>, on: boolean) {
   const [version, setVersion] = useState(0);
   useEffect(() => {
      const el = box.current;
      if (!on || !el) return;
      const o = new MutationObserver(() => setVersion((n) => n + 1));
      o.observe(el, { childList: true, subtree: true, characterData: true });
      return () => o.disconnect();
   }, [box, on]);
   return version;
}

/**
 * A panel file hit: its current text (the index may lag). Rendered (the Session's Frontend `PanelPreview`, inert)
 * or Source (lines with a match outlined); without a `Rendered`, Source only.
 */
export function PanelPreview({
   hit,
   client,
   query,
   sessionTitle,
   Rendered,
}: {
   hit: OverlayHit;
   client: HarnessClient;
   query: string;
   sessionTitle: string | null;
   Rendered?: ComponentType<PanelPreviewProps>;
}) {
   const [state, setState] = useState<State>(null);
   const [picked, setPicked] = useState<Mode>(lastMode);
   const mode: Mode = Rendered ? picked : "source";
   const first = useRef<HTMLDivElement>(null);
   const box = useRef<HTMLDivElement>(null);
   const { sessionId, path } = hit;
   const api = useMemo(
      () => (sessionId ? client.sessionApi(sessionId) : null),
      [client, sessionId],
   );
   useEffect(() => {
      if (!api || !path) return;
      let live = true;
      setState(null);
      api.panelSourceRead(path).then(
         (r) => live && setState({ content: r.content }),
         (e) => live && setState({ error: String(e) }),
      );
      return () => {
         live = false;
      };
   }, [api, path]);
   const lines = useMemo(
      () => (state && "content" in state ? state.content.split("\n").slice(0, MAX_LINES) : null),
      [state],
   );
   useEffect(() => {
      if (lines && mode === "source") first.current?.scrollIntoView?.({ block: "center" });
   }, [lines, mode]);

   // Rendered: the Frontend loads the file itself, so mark (and scroll to the first match) as its DOM fills in.
   const showRendered = mode === "rendered" && !!lines;
   const version = useDomVersion(box, showRendered);
   const scrolled = useRef(false);
   useQueryHighlight(box, showRendered ? query : "", version, (r) => {
      if (scrolled.current) return;
      scrolled.current = true;
      r.startContainer.parentElement?.scrollIntoView?.({ block: "center" });
   });

   const pick = (v: string) => {
      if (v !== "rendered" && v !== "source") return;
      lastMode = v;
      scrolled.current = false;
      setPicked(v);
   };

   let firstHit = true;
   return (
      <div className="flex flex-col gap-3">
         <div className="flex items-start gap-3">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
               <h3 className="select-text font-mono text-sm font-semibold">{path}</h3>
               {sessionTitle && <p className="text-xs text-muted-foreground">{sessionTitle}</p>}
            </div>
            {Rendered && (
               <ToggleGroup
                  type="single"
                  value={mode}
                  onValueChange={pick}
                  aria-label="Panel preview"
                  className="shrink-0"
               >
                  <ToggleGroupItem value="rendered">Rendered</ToggleGroupItem>
                  <ToggleGroupItem value="source">Source</ToggleGroupItem>
               </ToggleGroup>
            )}
         </div>
         {state === null && <p className="text-sm text-muted-foreground">Loading…</p>}
         {state && "error" in state && (
            <p className="select-text text-sm text-destructive">
               Could not read the panel: {state.error}
            </p>
         )}
         {showRendered && Rendered && api && path && (
            <div ref={box} className="min-w-0">
               <Rendered api={api} path={path} />
            </div>
         )}
         {lines && mode === "source" && (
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
