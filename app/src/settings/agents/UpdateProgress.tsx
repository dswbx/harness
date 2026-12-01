import type { AgentUpdate } from "@harness/api";
import { Badge, Button, Progress, Spinner } from "@harness/ui";
import { type MouseEvent, useCallback, useEffect, useState } from "react";
import type { AgentUpdatesApi } from "./useAgentUpdates";

/** Buttons inside a clickable table row must not open the row. */
const own = (run: () => void) => (e: MouseEvent) => {
   e.stopPropagation();
   run();
};

/**
 * Where an Agent's update stands, for the Version cell and the detail header: waiting, queued,
 * downloading, checking, updated or failed. Nothing for an available update (the caller shows its badge).
 */
export function UpdateProgress({ update: u, api }: { update: AgentUpdate; api: AgentUpdatesApi }) {
   const s = u.state;
   const note = "text-xs text-muted-foreground";
   switch (s.type) {
      case "available":
         return null;
      case "waiting":
         return s.sessions === 0 ? (
            <span className={note}>Queued</span>
         ) : (
            <div className="flex flex-col items-start gap-1">
               <span className={note}>
                  Waiting for {s.sessions} {s.sessions === 1 ? "session" : "sessions"}
               </span>
               <Button
                  size="sm"
                  variant="outline"
                  className="h-6 px-2"
                  onClick={own(() => void api.update([u.agent_id], true))}
               >
                  Install now
               </Button>
            </div>
         );
      case "downloading":
         return (
            <div className="flex w-32 flex-col gap-1">
               <span className={note}>
                  Downloading v{u.latest}
                  {s.percent !== null && ` · ${s.percent}%`}
               </span>
               <Progress value={s.percent} aria-label={`Downloading ${u.name} v${u.latest}`} />
            </div>
         );
      case "checking":
         return (
            <span className={`flex items-center gap-1 ${note}`}>
               <Spinner /> Checking
            </span>
         );
      case "updated":
         return <Updated update={u} api={api} />;
      case "failed":
         return (
            <div className="flex flex-col items-start gap-1">
               <span className="text-xs text-destructive" title={s.error}>
                  Kept v{u.current} · check failed
               </span>
               <Button
                  size="sm"
                  variant="outline"
                  className="h-6 px-2"
                  onClick={own(() => void api.skip(u.agent_id, u.latest, true))}
               >
                  Skip this version
               </Button>
            </div>
         );
   }
}

/** "Updated", and while Sessions still run the old version: "N sessions keep vOld · Restart". */
function Updated({ update: u, api }: { update: AgentUpdate; api: AgentUpdatesApi }) {
   const [stale, setStale] = useState<string[]>([]);
   const { staleSessions, restartSessions } = api;
   const load = useCallback(
      () =>
         staleSessions(u.agent_id).then(
            (ps) => setStale(ps.map((p) => p.session_id)),
            () => setStale([]),
         ),
      [staleSessions, u.agent_id],
   );
   useEffect(() => {
      void load();
   }, [load]);
   return (
      <div className="flex flex-col items-start gap-1">
         <Badge variant="success">Updated</Badge>
         {stale.length > 0 && (
            <span className="text-xs text-muted-foreground">
               {stale.length} {stale.length === 1 ? "session keeps" : "sessions keep"} v{u.current}{" "}
               ·{" "}
               <button
                  type="button"
                  className="text-primary underline-offset-4 hover:underline"
                  onClick={own(() => void restartSessions(stale).then(load, load))}
               >
                  Restart
               </button>
            </span>
         )}
      </div>
   );
}
