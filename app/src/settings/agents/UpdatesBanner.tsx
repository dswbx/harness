import { openExternalLink } from "@harness/api";
import { Button, Popover, PopoverContent, PopoverTrigger, ScrollArea } from "@harness/ui";
import { CircleArrowUp } from "lucide-react";
import { AgentIcon } from "./AgentIcon";
import type { AgentUpdatesApi } from "./useAgentUpdates";

/**
 * "N updates available" over the Agents overview: "Update all" (waits for working Sessions) and
 * "What's new" (each update's versions and website; the ACP Registry has no changelog).
 */
export function UpdatesBanner({ api }: { api: AgentUpdatesApi }) {
   const list = api.counted;
   if (!list.length) return null;
   // Only what is not already queued or running.
   const startable = list.some((x) => x.state.type === "available" || x.state.type === "failed");
   return (
      <div className="flex items-start gap-3 rounded-lg border bg-muted/30 p-4 text-sm">
         <CircleArrowUp className="mt-0.5 size-4 shrink-0 text-sky-500" />
         <div className="min-w-0 flex-1">
            <p className="font-medium">
               {list.length} {list.length === 1 ? "update" : "updates"} available
            </p>
            <p className="text-muted-foreground">
               {list.map((x) => `${x.name} ${x.current} → ${x.latest}`).join(" · ")}. Running
               sessions keep the old version until they restart.
            </p>
         </div>
         <div className="flex shrink-0 flex-col gap-1.5">
            <Button size="sm" disabled={!startable} onClick={() => void api.updateAll()}>
               Update all
            </Button>
            <Popover>
               <PopoverTrigger asChild>
                  <Button size="sm" variant="outline">
                     What's new
                  </Button>
               </PopoverTrigger>
               <PopoverContent align="end" className="w-80 p-0 text-sm">
                  <ScrollArea
                     className="max-h-[min(24rem,var(--radix-popover-content-available-height))]"
                     viewportClassName="max-h-[inherit] p-1"
                  >
                     <ul className="grid">
                        {list.map((x) => (
                           <li key={x.agent_id} className="flex items-center gap-3 px-2 py-2">
                              <AgentIcon icon={x.icon} name={x.name} />
                              <div className="min-w-0 flex-1">
                                 <p className="truncate font-medium">{x.name}</p>
                                 <p className="font-mono text-xs text-muted-foreground">
                                    v{x.current} → v{x.latest}
                                 </p>
                              </div>
                              {x.website && (
                                 <a
                                    href={x.website}
                                    target="_blank"
                                    rel="noreferrer"
                                    onClick={(e) => openExternalLink(e, x.website!)}
                                    className="shrink-0 text-xs text-primary underline-offset-4 hover:underline"
                                 >
                                    Website
                                 </a>
                              )}
                           </li>
                        ))}
                     </ul>
                  </ScrollArea>
               </PopoverContent>
            </Popover>
         </div>
      </div>
   );
}
