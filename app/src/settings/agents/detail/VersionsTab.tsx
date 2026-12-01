import type { AgentInfo } from "@harness/api";
import { Button, cn, Switch } from "@harness/ui";
import { useId } from "react";
import { checkLine } from "../status";

/** The installed version, the hold switch, the version kept for rollback, and the last conformance check. */
export function VersionsTab({
   agent: a,
   onHold,
   onRollback,
}: {
   agent: AgentInfo;
   /** Holds or releases the version; missing for a Custom Agent (nothing updates it). */
   onHold?: (hold: boolean) => void;
   onRollback: () => void;
}) {
   const holdId = useId();
   const line = checkLine(a);
   const previous = a.install?.previous;
   return (
      <div className="grid gap-3">
         <div className="divide-y rounded-lg border">
            <div className="flex items-center gap-3 px-3 py-2.5">
               <div className="flex-1">
                  <div className="font-medium">Current version</div>
                  {line && (
                     <p
                        className={cn(
                           "line-clamp-2 text-xs",
                           line.ok ? "text-muted-foreground" : "text-destructive",
                        )}
                     >
                        {line.text}
                     </p>
                  )}
               </div>
               <span className="font-mono text-xs">{a.version ? `v${a.version}` : "–"}</span>
            </div>
            {onHold && (
               <div className="flex items-center gap-3 px-3 py-2.5">
                  <label htmlFor={holdId} className="flex-1">
                     <div className="font-medium">Hold this version</div>
                     <p className="text-xs text-muted-foreground">A held Agent is not updated.</p>
                  </label>
                  <Switch
                     id={holdId}
                     checked={!!a.install?.held}
                     onCheckedChange={(on) => onHold(on)}
                  />
               </div>
            )}
            <div className="flex items-center gap-3 px-3 py-2.5">
               <div className="flex-1">
                  <div className="font-medium">Previous version</div>
                  <p className="text-xs text-muted-foreground">
                     {previous
                        ? "Kept for rollback. Rolling back holds the Agent at that version."
                        : "None kept."}
                  </p>
               </div>
               {previous && (
                  <>
                     <span className="font-mono text-xs">v{previous.version}</span>
                     <Button size="sm" variant="outline" onClick={onRollback}>
                        Roll back
                     </Button>
                  </>
               )}
            </div>
         </div>
      </div>
   );
}
