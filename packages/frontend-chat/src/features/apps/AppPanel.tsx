import {
   type AppDef,
   type AppInfo,
   codec,
   openExternalUrl,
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
   ExternalLink,
   Globe,
   Play,
   RotateCcw,
   RotateCw,
   ScrollText,
   Square,
   Trash2,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { PanelHeader } from "../../panels/PanelHeader";
import { type WebLocation, WebSurface } from "../web/WebSurface";
import { AppLogs, LogLines, useAppLog } from "./AppLogs";
import { appBody, appDot, endedText, hostOf, pathOf } from "./apps";

/** The logs drawer is open (per Session and App). */
const logsStore = (sessionId: string, appId: string) =>
   storedValue<boolean>({
      key: `harness.apps.logs.${sessionId}#${appId}`,
      scope: { session: sessionId },
      parse: codec.onOff(false),
      serialize: (v) => (v ? "on" : "off"),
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
   pressed,
   disabled,
   children,
}: {
   label: string;
   onClick: () => void;
   pressed?: boolean;
   disabled?: boolean;
   children: ReactNode;
}) {
   return (
      <Tooltip content={label} side="bottom">
         <Button
            size="icon"
            variant="ghost"
            className={cn("size-7", pressed && "bg-accent text-accent-foreground")}
            aria-label={label}
            aria-pressed={pressed}
            disabled={disabled}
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
 * An App's panel (ADR 0033): a header with its state, address and controls, and a body by its state:
 * a Start button while stopped, a spinner while starting, its page (through the Harness proxy) while
 * running, the reason and last log lines when it ended. The logs drawer shows at the bottom.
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
   const logsOpen = useStoredValue(store);
   // Starting opens the drawer until the user closes it.
   const [dismissed, setDismissed] = useState(false);
   useEffect(() => {
      if (body !== "starting") setDismissed(false);
   }, [body]);
   const showLogs = logsOpen || (body === "starting" && !dismissed);
   const lines = useAppLog(api, def.id);
   const [reloadKey, setReloadKey] = useState(0);
   const [where, setWhere] = useState<WebLocation | null>(null);
   useEffect(() => {
      if (body !== "running") setWhere(null);
   }, [body]);
   const [, copy] = useCopied();

   const act = (what: string, f: (id: string) => Promise<void>) => () =>
      void f(def.id).catch((e) => console.error(`${what} app failed`, e));
   const start = act("start", api.appStart);
   const stop = act("stop", api.appStop);
   const restart = act("restart", api.appRestart);
   const remove = act("remove", api.appRemove);
   const live = body === "running" || body === "starting";
   const url = info?.url ?? null;
   const pill = (where && pathOf(where.href)) || host;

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
         >
            {/* Only the room the name leaves; hidden when that is too small, so the name wins. */}
            <div className="@container flex min-w-0 flex-1 basis-0">
               {pill && (
                  <span
                     className="hidden max-w-full min-w-0 truncate @min-[4.5rem]:inline-block rounded-full bg-muted px-2 py-0.5 font-mono text-[11px] text-muted-foreground"
                     title={where?.href ?? host ?? undefined}
                  >
                     {pill}
                  </span>
               )}
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
               <IconButton
                  label="Reload"
                  disabled={body !== "running"}
                  onClick={() => setReloadKey((k) => k + 1)}
               >
                  <RotateCw />
               </IconButton>
               <IconButton
                  label="Open in browser"
                  disabled={!url}
                  onClick={() => url && openExternalUrl(url)}
               >
                  <ExternalLink />
               </IconButton>
               <IconButton label="Restart" onClick={restart}>
                  <RotateCcw />
               </IconButton>
               <IconButton label="Stop" disabled={!live || !def.command} onClick={stop}>
                  <Square />
               </IconButton>
               <IconButton
                  label={showLogs ? "Hide logs" : "Show logs"}
                  pressed={showLogs}
                  onClick={() => {
                     if (showLogs) setDismissed(true);
                     store.set(!showLogs);
                  }}
               >
                  <ScrollText />
               </IconButton>
            </div>
         </PanelHeader>
         <div className="relative flex min-h-0 flex-1 flex-col" data-app-body={body}>
            {body === "running" && url ? (
               <div className="relative min-h-0 flex-1">
                  <WebSurface
                     url={url}
                     title={def.name}
                     reloadKey={reloadKey}
                     onLocation={setWhere}
                  />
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
            {showLogs && <AppLogs lines={lines} />}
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
