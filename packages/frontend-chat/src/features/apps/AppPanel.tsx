import {
   type AppDef,
   type AppInfo,
   errText,
   type SessionApi,
   storedValue,
   useStoredValue,
} from "@harness/api";
import {
   Button,
   cn,
   DropdownMenuItem,
   DropdownMenuSeparator,
   Spinner,
   Tooltip,
   useCopied,
} from "@harness/ui";
import {
   Copy,
   Globe,
   Play,
   RotateCcw,
   RotateCw,
   Square,
   SquareTerminal,
   Trash2,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { PanelHeader } from "../../panels/PanelHeader";
import { WebSurface } from "../web/WebSurface";
import { AppLogs, LogLines, useAppLog } from "./AppLogs";
import {
   appBody,
   appDot,
   type ConsoleState,
   endedText,
   hostOf,
   parseConsole,
   portOf,
} from "./apps";

const logsStore = (sessionId: string, appId: string) =>
   storedValue<ConsoleState>({
      key: `harness.apps.logs.${sessionId}#${appId}`,
      scope: { session: sessionId },
      parse: parseConsole,
      serialize: (v) => JSON.stringify({ v: 1, open: v.open, height: v.height }),
   });

const DOT_CLASS = {
   ok: "bg-emerald-500",
   busy: "bg-amber-500",
   error: "bg-red-500",
} as const;

/** The state dot before the App's name: as on its stripe icon; a stopped App shows a hollow one. */
function StateDot({ info }: { info: AppInfo | undefined }) {
   const dot = appDot(info);
   return (
      <span
         aria-hidden
         className={cn(
            "size-2 shrink-0 rounded-full",
            dot && dot !== true ? DOT_CLASS[dot] : "border border-muted-foreground/60",
         )}
      />
   );
}

function IconButton({
   label,
   onClick,
   children,
}: {
   label: string;
   onClick: () => void;
   children: ReactNode;
}) {
   return (
      <Tooltip content={label} side="top">
         <Button
            size="icon"
            variant="ghost"
            className="size-6"
            aria-label={label}
            onClick={onClick}
         >
            {children}
         </Button>
      </Tooltip>
   );
}

/** The centered content of a panel body that shows no page. */
function Center({ children }: { children: ReactNode }) {
   return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
         {children}
      </div>
   );
}

/**
 * An App's panel (ADR 0035): a header with its state and menu, a body by its state, and a footer with
 * the Console toggle, the port and Restart, Reload and Stop. The body:
 * a Start button while stopped, a spinner while starting, its page (through the Harness proxy) while
 * running, the reason and last log lines when it ended. The console drawer sits above the footer.
 */
export function AppPanel({
   api,
   def,
   info,
}: {
   api: SessionApi;
   def: AppDef;
   info: AppInfo | undefined;
}) {
   const body = appBody(def, info);
   const host = hostOf(info, def);
   const store = useMemo(() => logsStore(api.sessionId, def.id), [api.sessionId, def.id]);
   const { open: logsOpen, height } = useStoredValue(store);
   // Starting opens the drawer until the user closes it.
   const [dismissed, setDismissed] = useState(false);
   useEffect(() => {
      if (body !== "starting") setDismissed(false);
   }, [body]);
   const showLogs = logsOpen || (body === "starting" && !dismissed);
   const lines = useAppLog(api, def.id);
   const [reloadKey, setReloadKey] = useState(0);
   const [, copy] = useCopied();
   const [error, setError] = useState<string | null>(null);

   const act = (f: (id: string) => Promise<void>) => () => {
      setError(null);
      void f(def.id).catch((e) => setError(errText(e)));
   };
   const start = act(api.appStart);
   const stop = act(api.appStop);
   const restart = act(api.appRestart);
   const remove = act(api.appRemove);
   const url = info?.url ?? null;
   const state = info?.state.type;
   const port = portOf(info, def);
   const canReload = body === "running";
   const canStop = !!def.command && (state === "starting" || state === "running");
   const canRestart =
      !!def.command && (state === "running" || state === "exited" || state === "failed");

   return (
      <>
         <PanelHeader
            title={
               <span className="flex min-w-0 items-center gap-2">
                  <StateDot info={info} />
                  <span className="truncate">{def.name}</span>
               </span>
            }
            titleHint={def.command ?? undefined}
            menu={
               <>
                  <DropdownMenuItem
                     disabled={!url}
                     onSelect={() => url && void copy(absolute(url))}
                  >
                     <Copy /> Copy URL
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                     className="text-destructive focus:text-destructive"
                     onSelect={remove}
                  >
                     <Trash2 /> Remove app
                  </DropdownMenuItem>
               </>
            }
         />
         {error && (
            <div
               role="alert"
               className="shrink-0 select-text border-b px-3 py-1.5 text-xs text-destructive"
            >
               {error}
            </div>
         )}
         <div className="relative flex min-h-0 flex-1 flex-col" data-app-body={body}>
            {body === "running" && url ? (
               <div className="relative min-h-0 flex-1">
                  <WebSurface url={url} title={def.name} reloadKey={reloadKey} />
               </div>
            ) : body === "loading" ? null : body === "starting" ? (
               <Center>
                  <Spinner className="size-5 text-muted-foreground" />
                  <p className="text-sm text-muted-foreground">Waiting for {host ?? "the app"}…</p>
               </Center>
            ) : body === "stopped" ? (
               <Center>
                  <div className="grid size-11 place-items-center rounded-xl border bg-muted/50 text-muted-foreground">
                     <Globe className="size-5" />
                  </div>
                  <p className="text-sm font-medium">{def.name} is not running</p>
                  <Button size="sm" onClick={start}>
                     <Play /> Start {def.name}
                  </Button>
                  <code className="max-w-full truncate font-mono text-[11px] text-muted-foreground">
                     {def.command ?? host}
                  </code>
               </Center>
            ) : body === "missing" ? (
               <Center>
                  <p className="text-sm font-medium">Nothing listens on {host}</p>
                  <p className="text-xs text-muted-foreground">Start the server, then try again.</p>
                  <Button size="sm" variant="outline" onClick={start}>
                     <RotateCw /> Retry
                  </Button>
               </Center>
            ) : (
               <Center>
                  <p className="text-sm font-medium">{info && endedText(def.name, info)}</p>
                  {lines.length > 0 && (
                     <LogLines
                        lines={lines.slice(-8)}
                        className="w-full max-w-lg rounded-md border bg-muted/40 px-3 py-2 text-left"
                     />
                  )}
                  <Button size="sm" onClick={restart}>
                     <RotateCcw /> Restart
                  </Button>
               </Center>
            )}
            {showLogs && (
               <AppLogs
                  lines={lines}
                  height={height}
                  onHeight={(h) => store.set({ open: logsOpen, height: h })}
               />
            )}
         </div>
         <div className="flex h-8 shrink-0 items-center gap-1 border-t px-1.5">
            <Tooltip content={showLogs ? "Hide console" : "Show console"} side="top">
               <Button
                  size="sm"
                  variant="ghost"
                  className={cn("h-6 gap-1.5 px-1.5 text-xs", showLogs && "bg-accent")}
                  aria-pressed={showLogs}
                  onClick={() => {
                     if (showLogs) setDismissed(true);
                     store.set({ open: !showLogs, height });
                  }}
               >
                  <SquareTerminal /> Console
               </Button>
            </Tooltip>
            {port != null && (
               <Tooltip
                  content={`Listens on localhost:${port}.${
                     info?.proxy_port != null
                        ? ` Shown through the Harness proxy on ${info.proxy_port}.`
                        : ""
                  }`}
                  side="top"
               >
                  <span className="truncate px-1 text-xs text-muted-foreground">Port {port}</span>
               </Tooltip>
            )}
            <div className="ml-auto flex shrink-0 items-center gap-0.5">
               {canRestart && (
                  <IconButton label="Restart" onClick={restart}>
                     <RotateCcw />
                  </IconButton>
               )}
               {canReload && (
                  <IconButton label="Reload" onClick={() => setReloadKey((k) => k + 1)}>
                     <RotateCw />
                  </IconButton>
               )}
               {canStop && (
                  <IconButton label="Stop" onClick={stop}>
                     <Square />
                  </IconButton>
               )}
            </div>
         </div>
      </>
   );
}

/** `url` resolved against this page (the mock's App page is a path). */
const absolute = (url: string) => {
   try {
      return new URL(url, window.location.href).href;
   } catch {
      return url;
   }
};
