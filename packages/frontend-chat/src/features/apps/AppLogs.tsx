import type { AppLogLine, SessionApi } from "@harness/api";
import { clamp, cn, ResizeHandle, ScrollArea, useDragDelta } from "@harness/ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { DEFAULT_CONSOLE_HEIGHT } from "./apps";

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

const MIN_HEIGHT = 80;

/**
 * The console drawer above an App panel's footer. It follows new lines while scrolled to the end. Its
 * top edge drags (80px to 70% of the panel); `onHeight` gets the height when the drag ends.
 */
export function AppLogs({
   lines,
   height,
   onHeight,
}: {
   lines: readonly AppLogLine[];
   height: number;
   onHeight: (h: number) => void;
}) {
   const viewport = useRef<HTMLDivElement>(null);
   const root = useRef<HTMLDivElement>(null);
   const atEnd = useRef(true);
   useLayoutEffect(() => {
      const v = viewport.current;
      if (v && atEnd.current && lines.length > 0) v.scrollTop = v.scrollHeight;
   }, [lines]);
   const [drag, setDrag] = useState<number | null>(null);
   const start = useRef(height);
   const last = useRef(height);
   const max = () => Math.max(MIN_HEIGHT, (root.current?.parentElement?.clientHeight ?? 600) * 0.7);
   const onPointerDown = useDragDelta({
      cursor: "row-resize",
      onStart: () => {
         start.current = root.current?.clientHeight ?? height;
         last.current = start.current;
      },
      onDelta: (_, dy) => {
         last.current = clamp(start.current - dy, MIN_HEIGHT, max());
         setDrag(last.current);
      },
      onEnd: () => {
         onHeight(Math.round(last.current));
         setDrag(null);
      },
   });
   return (
      <div
         ref={root}
         className="relative flex shrink-0 flex-col border-t bg-muted/30"
         style={{ height: drag ?? height, maxHeight: "70%", minHeight: MIN_HEIGHT }}
         aria-label="App console"
      >
         <ResizeHandle
            label="Resize console"
            orientation="horizontal"
            style={{ left: 0, right: 0, top: -4, height: 8 }}
            onPointerDown={onPointerDown}
            onDoubleClick={() => onHeight(DEFAULT_CONSOLE_HEIGHT)}
         />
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
