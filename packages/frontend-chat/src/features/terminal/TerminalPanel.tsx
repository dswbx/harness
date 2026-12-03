import type { SessionApi, TerminalInfo } from "@harness/api";
import { type TerminalHandle, TerminalView } from "@harness/frontend-kit/terminal";
import {
   Button,
   DropdownMenu,
   DropdownMenuContent,
   DropdownMenuItem,
   DropdownMenuSeparator,
   DropdownMenuTrigger,
   Tooltip,
} from "@harness/ui";
import { Check, ChevronDown, Plus, RotateCcw, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { PanelHeader } from "../../panels/PanelHeader";
import { type PanelTab, PanelTabs } from "../../panels/PanelTabs";

const sameTabs = (a: TerminalInfo[], b: TerminalInfo[]) => JSON.stringify(a) === JSON.stringify(b);
/** Below this panel width the tabs collapse into one picker. */
const NARROW = 320;
const TITLES_POLL = 2000;

/** The Session's Terminals as tabs in a panel (ADR 0017). Every tab keeps its xterm mounted, so screens survive switching. */
export default function TerminalPanel({
   api,
   active,
   show,
}: {
   api: SessionApi;
   active: boolean;
   /** A tab to show (a fresh object each time the panel is opened at it). */
   show?: { id: number } | null;
}) {
   const [tabs, setTabs] = useState<TerminalInfo[]>([]);
   const [sel, setSel] = useState<number | null>(null);
   const [unread, setUnread] = useState<Set<number>>(new Set());
   const [narrow, setNarrow] = useState(false);
   const body = useRef<HTMLDivElement>(null);
   const handles = useRef(new Map<number, TerminalHandle>());
   const cur = tabs.find((t) => t.id === sel)?.id ?? tabs[0]?.id ?? null;

   const refresh = useCallback(
      () =>
         api.terminalList().then(
            (next) => setTabs((prev) => (sameTabs(prev, next) ? prev : next)),
            () => {},
         ),
      [api],
   );
   useEffect(() => {
      void refresh();
      let off: (() => void) | null = null;
      let gone = false;
      void api.terminalsChanged(() => void refresh()).then((u) => (gone ? u() : (off = u)));
      return () => {
         gone = true;
         off?.();
      };
   }, [api, refresh]);
   useEffect(() => {
      if (!show) return;
      setSel(show.id);
      void refresh();
   }, [show, refresh]);
   // Titles and the busy dot change without an event.
   useEffect(() => {
      if (!active) return;
      void refresh();
      const timer = setInterval(() => void refresh(), TITLES_POLL);
      return () => clearInterval(timer);
   }, [active, refresh]);

   useEffect(() => {
      const el = body.current;
      if (!el) return;
      const ro = new ResizeObserver(() => setNarrow(el.clientWidth > 0 && el.clientWidth < NARROW));
      ro.observe(el);
      return () => ro.disconnect();
   }, []);

   // Viewing a tab clears its dot.
   useEffect(() => {
      if (active && cur != null)
         setUnread((u) => (u.has(cur) ? new Set([...u].filter((x) => x !== cur)) : u));
   }, [active, cur]);

   const open = () =>
      void api.terminalOpen().then(
         (id) => refresh().then(() => setSel(id)),
         () => {},
      );
   const close = (id: number) => {
      if (id === cur) {
         const i = tabs.findIndex((t) => t.id === id);
         setSel((tabs[i + 1] ?? tabs[i - 1])?.id ?? null);
      }
      // The core makes a fresh tab when the last one closes.
      void api.terminalClose(id).then(refresh, () => {});
   };
   const onHandle = useCallback(
      (id: number, h: TerminalHandle | null) =>
         void (h ? handles.current.set(id, h) : handles.current.delete(id)),
      [],
   );
   const onActivity = useCallback(
      (id: number) => setUnread((u) => (u.has(id) ? u : new Set(u).add(id))),
      [],
   );
   const shortcutRef = useRef<(key: "t" | "w" | number) => void>(() => {});
   shortcutRef.current = (key) => {
      if (key === "t") open();
      else if (key === "w") cur != null && close(cur);
      else if (tabs[key - 1]) setSel(tabs[key - 1]!.id);
   };
   const onShortcut = useCallback((key: "t" | "w" | number) => shortcutRef.current(key), []);

   const index = tabs.findIndex((t) => t.id === cur);
   const dots = (t: TerminalInfo) => (
      <>
         {t.busy && (
            <span className="size-1.5 shrink-0 rounded-full bg-green-500" aria-label="Running" />
         )}
         {unread.has(t.id) && t.id !== cur && (
            <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-label="New output" />
         )}
      </>
   );

   const newTerminal = (
      <Tooltip content="New terminal (Cmd+T)" side="bottom">
         <Button
            size="icon"
            variant="ghost"
            className="size-7 shrink-0"
            aria-label="New terminal"
            onClick={open}
         >
            <Plus />
         </Button>
      </Tooltip>
   );

   return (
      <>
         <PanelHeader>
            {narrow ? (
               <>
                  <DropdownMenu>
                     <DropdownMenuTrigger asChild>
                        <Button
                           variant="ghost"
                           size="sm"
                           className="h-7 min-w-0 gap-1 px-2 text-xs data-[state=open]:bg-accent"
                           aria-label="Terminals"
                        >
                           {tabs.some((t) => t.id !== cur && unread.has(t.id)) && (
                              <span className="size-1.5 shrink-0 rounded-full bg-primary" />
                           )}
                           <span className="truncate">
                              {tabs[index]
                                 ? `${tabs[index].title} ${index + 1}/${tabs.length}`
                                 : "Terminal"}
                           </span>
                           <ChevronDown className="shrink-0" />
                        </Button>
                     </DropdownMenuTrigger>
                     <DropdownMenuContent align="start" className="w-48">
                        {tabs.map((t) => (
                           <DropdownMenuItem key={t.id} onSelect={() => setSel(t.id)}>
                              <span className="truncate">{t.title}</span>
                              {dots(t)}
                              {t.id === cur && <Check className="ml-auto" />}
                           </DropdownMenuItem>
                        ))}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onSelect={() => cur != null && close(cur)}>
                           <X /> Close terminal
                        </DropdownMenuItem>
                     </DropdownMenuContent>
                  </DropdownMenu>
                  {newTerminal}
               </>
            ) : (
               <PanelTabs
                  label="Terminals"
                  tabs={tabs.map(
                     (t): PanelTab<number> => ({ id: t.id, name: t.title, after: dots(t) }),
                  )}
                  active={cur}
                  onSelect={setSel}
                  onClose={close}
               >
                  {newTerminal}
               </PanelTabs>
            )}
            <div className="flex-1" />
            <Tooltip content="Restart shell" side="bottom">
               <Button
                  size="icon"
                  variant="ghost"
                  className="size-7"
                  aria-label="Restart shell"
                  disabled={cur == null}
                  onClick={() =>
                     cur != null &&
                     void api.terminalKill(cur).then(() => handles.current.get(cur)?.restart())
                  }
               >
                  <RotateCcw />
               </Button>
            </Tooltip>
         </PanelHeader>
         <div ref={body} className="relative min-h-0 flex-1">
            {tabs.map((t) => (
               <TerminalView
                  key={t.id}
                  api={api}
                  id={t.id}
                  visible={active && t.id === cur}
                  onHandle={onHandle}
                  onActivity={onActivity}
                  onShortcut={onShortcut}
               />
            ))}
         </div>
      </>
   );
}
