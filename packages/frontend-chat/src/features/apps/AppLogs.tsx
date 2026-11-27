import type { AppLogLine, SessionApi } from "@harness/api";
import { cn, ScrollArea } from "@harness/ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

/** Lines kept in a View; the core keeps 256 KB per App. */
const MAX_LINES = 2000;

/**
 * The App's log lines (ADR 0033): read once, then from the last cursor on each `AppLogChanged` for
 * this App. One read at a time; a change during a read reads again after it.
 */
export function useAppLog(
   api: Pick<SessionApi, "appLogRead" | "appLogChanged">,
   appId: string,
): AppLogLine[] {
   const [lines, setLines] = useState<AppLogLine[]>([]);
   useEffect(() => {
      let live = true;
      let next = 0;
      let busy = false;
      let again = false;
      setLines([]);
      const read = () => {
         if (busy) {
            again = true;
            return;
         }
         busy = true;
         api.appLogRead(appId, next).then(
            (r) => {
               busy = false;
               if (!live) return;
               // The cursor went back: the Harness restarted and the log is new.
               const fresh = r.next < next;
               next = r.next;
               if (fresh || r.lines.length > 0)
                  setLines((l) => (fresh ? r.lines : [...l, ...r.lines]).slice(-MAX_LINES));
               if (again) {
                  again = false;
                  read();
               }
            },
            (e) => {
               busy = false;
               console.error("read app log failed", e);
            },
         );
      };
      read();
      const off = api.appLogChanged((id) => id === appId && read());
      return () => {
         live = false;
         void off.then((f) => f());
      };
   }, [api, appId]);
   return lines;
}

const SOURCE_CLASS: Record<AppLogLine["source"], string> = {
   stdout: "",
   stderr: "text-red-600 dark:text-red-400",
   console: "",
   harness: "text-muted-foreground",
};

/** Log lines in mono text; browser console lines are tagged. */
export function LogLines({
   lines,
   className,
}: {
   lines: readonly AppLogLine[];
   className?: string;
}) {
   return (
      <div className={cn("font-mono text-[11px] leading-[1.6]", className)}>
         {lines.map((l) => (
            <div
               key={l.seq}
               className={cn("whitespace-pre-wrap break-words", SOURCE_CLASS[l.source])}
            >
               {l.source === "console" && (
                  <span className="mr-1.5 rounded bg-sky-500/15 px-1 text-[10px] text-sky-700 dark:text-sky-300">
                     console
                  </span>
               )}
               {l.text}
            </div>
         ))}
      </div>
   );
}

/** The logs drawer at the bottom of an App panel. It follows new lines while scrolled to the end. */
export function AppLogs({ lines }: { lines: readonly AppLogLine[] }) {
   const viewport = useRef<HTMLDivElement>(null);
   const atEnd = useRef(true);
   useLayoutEffect(() => {
      const v = viewport.current;
      if (v && atEnd.current && lines.length > 0) v.scrollTop = v.scrollHeight;
   }, [lines]);
   return (
      <div className="flex h-44 shrink-0 flex-col border-t bg-muted/30" aria-label="App logs">
         <ScrollArea
            className="min-h-0 flex-1"
            viewportRef={viewport}
            onViewportScroll={(e) => {
               const v = e.currentTarget;
               atEnd.current = v.scrollHeight - v.scrollTop - v.clientHeight < 8;
            }}
         >
            {lines.length === 0 ? (
               <p className="px-3 py-2 text-xs text-muted-foreground">No output yet.</p>
            ) : (
               <LogLines lines={lines} className="px-3 py-2" />
            )}
         </ScrollArea>
      </div>
   );
}
