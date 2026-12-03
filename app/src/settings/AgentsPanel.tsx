import type { HarnessClient } from "@harness/api";
import {
   Button,
   Dialog,
   DialogContent,
   DialogDescription,
   DialogFooter,
   DialogHeader,
   DialogTitle,
} from "@harness/ui";
import { useEffect, useState } from "react";
import { AgentDetail, type DetailTab } from "./agents/AgentDetail";
import { AgentsOverview } from "./agents/AgentsOverview";
import { type AgentsData, useAgentsData } from "./agents/useAgentsData";
import type { AgentUpdatesApi } from "./agents/useAgentUpdates";

/** Where Settings › Agents opens: an Agent's detail page (and tab), else the overview. */
export type AgentsTarget = { agentId?: string; tab?: DetailTab };

/** Installed Agents, the ACP Registry, and Custom Agents: an overview, and a detail page per Agent. */
export function AgentsPanel({
   client,
   onChanged,
   version = 0,
   target,
   updates,
   onOpenSession,
}: {
   client: HarnessClient;
   /** Called after the installed list changed. */
   onChanged?: () => void;
   /** Bumps when the core reports AgentsChanged: reloads the lists while mounted. */
   version?: number;
   /** A deep link: open this Agent (and tab). */
   target?: AgentsTarget | null;
   /** Agent updates (from `Shell`): banner, update states, prefs. */
   updates?: AgentUpdatesApi;
   /** Opens a Session and closes Settings (an account's "Sign in"). */
   onOpenSession?: (sessionId: string) => void;
}) {
   const data = useAgentsData({ client, onChanged, version });
   const [selected, setSelected] = useState<string | null>(target?.agentId ?? null);
   const [tab, setTab] = useState<DetailTab>(target?.tab ?? "overview");

   // A new deep link while the panel is open.
   useEffect(() => {
      if (!target) return;
      setSelected(target.agentId ?? null);
      setTab(target.tab ?? "overview");
   }, [target]);

   const open = (id: string | null) => {
      setSelected(id);
      setTab("overview");
   };
   const agent = selected ? data.agents.find((a) => a.id === selected) : undefined;

   return (
      <>
         {agent ? (
            <AgentDetail
               client={client}
               agent={agent}
               data={data}
               tab={tab}
               onTab={setTab}
               onBack={() => open(null)}
               updates={updates}
               version={version}
               onOpenSession={onOpenSession}
            />
         ) : (
            <AgentsOverview client={client} data={data} onOpen={open} updates={updates} />
         )}
         <AgentDialogs data={data} onRemoved={() => open(null)} />
      </>
   );
}

/** "Install without verification?" and "Remove Agent?". */
function AgentDialogs({ data, onRemoved }: { data: AgentsData; onRemoved: () => void }) {
   return (
      <>
         <Dialog
            open={data.unverified !== null}
            onOpenChange={(o) => !o && data.cancelUnverified()}
         >
            <DialogContent>
               <DialogHeader>
                  <DialogTitle>Install without verification?</DialogTitle>
                  <DialogDescription>
                     The ACP Registry lists no checksum for "{data.unverified?.name}", so the
                     Harness cannot check that the download is the file its author published. Only
                     continue if you trust the source. The download will run on your Mac with your
                     permissions.
                  </DialogDescription>
               </DialogHeader>
               <DialogFooter>
                  <Button variant="outline" onClick={data.cancelUnverified}>
                     Cancel
                  </Button>
                  <Button variant="destructive" onClick={data.installUnverified}>
                     Install unverified
                  </Button>
               </DialogFooter>
            </DialogContent>
         </Dialog>
         <Dialog open={data.toRemove !== null} onOpenChange={(o) => !o && data.cancelRemove()}>
            <DialogContent>
               <DialogHeader>
                  <DialogTitle>Remove Agent?</DialogTitle>
                  <DialogDescription>
                     "{data.toRemove?.name}" will be removed. Existing Sessions keep their own copy
                     of its launch settings.
                  </DialogDescription>
               </DialogHeader>
               {data.removeError && (
                  <p role="alert" className="text-sm text-destructive">
                     {data.removeError}
                  </p>
               )}
               <DialogFooter>
                  <Button variant="outline" onClick={data.cancelRemove}>
                     Cancel
                  </Button>
                  <Button
                     variant="destructive"
                     onClick={() => void data.remove().then((ok) => ok && onRemoved())}
                  >
                     Remove
                  </Button>
               </DialogFooter>
            </DialogContent>
         </Dialog>
      </>
   );
}
