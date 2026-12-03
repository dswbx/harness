import type { AgentInfo } from "@harness/api";
import { Button, cn, Switch } from "@harness/ui";
import { useId } from "react";
import { checkLine } from "../status";

/** The installed version, the hold switch, the version kept for rollback, and the last conformance check. */
export function VersionsTab({
   agent: a,
   onHold,
   onRollback,
   skipped,
   onUnskip,
}: {
   agent: AgentInfo;
   /** Holds or releases the version; missing for a Custom Agent (nothing updates it). */
   onHold?: (hold: boolean) => void;
   onRollback: () => void;
   /** Versions the user skipped; missing for a Custom Agent. */
   skipped?: string[];
   onUnskip: (version: string) => void;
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
            {skipped && (
               <div className="flex items-start gap-3 px-3 py-2.5">
                  <div className="flex-1">
                     <div className="font-medium">Skipped versions</div>
                     <p className="text-xs text-muted-foreground">
                        {skipped.length
                           ? "Not offered and never installed on their own."
                           : "None skipped."}
                     </p>
                  </div>
                  {skipped.length > 0 && (
                     <ul className="grid gap-1.5">
                        {skipped.map((v) => (
                           <li key={v} className="flex items-center justify-end gap-3">
                              <span className="font-mono text-xs">v{v}</span>
                              <Button size="sm" variant="outline" onClick={() => onUnskip(v)}>
                                 Unskip
                              </Button>
                           </li>
                        ))}
                     </ul>
                  )}
               </div>
            )}
         </div>
      </div>
   );
}
