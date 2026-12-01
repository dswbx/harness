import type { HarnessClient } from "@harness/api";
import { Input, Tabs, TabsContent, TabsList, TabsTrigger } from "@harness/ui";
import { Search } from "lucide-react";
import { useState } from "react";
import { SectionHeader } from "../SectionHeader";
import { CustomAgentForm } from "./CustomAgentForm";
import { InstalledTable } from "./InstalledTable";
import { RegistryList } from "./RegistryList";
import { filterInstalled } from "./status";
import { UpdatePrefsSection } from "./UpdatePrefsSection";
import { UpdatesBanner } from "./UpdatesBanner";
import type { AgentsData } from "./useAgentsData";
import type { AgentUpdatesApi } from "./useAgentUpdates";

type OverviewTab = "installed" | "registry" | "custom";

/** Settings › Agents: the installed Agents table, the ACP Registry and the Custom Agent form, in tabs. */
export function AgentsOverview({
   client,
   data,
   onOpen,
   updates,
}: {
   client: HarnessClient;
   data: AgentsData;
   /** Opens an installed Agent's detail page. */
   onOpen: (agentId: string) => void;
   /** Agent updates: the banner, update states and the update prefs. */
   updates?: AgentUpdatesApi;
}) {
   const [tab, setTab] = useState<OverviewTab>("installed");
   const [filter, setFilter] = useState("");

   return (
      <>
         <SectionHeader
            title="Agents"
            description="The coding Agents the Harness can run. Install them from the ACP Registry or add your own."
         />
         {updates && (
            <div className="mb-4 empty:hidden">
               <UpdatesBanner api={updates} />
            </div>
         )}
         <Tabs
            value={tab}
            onValueChange={(v) => setTab(v as OverviewTab)}
            className="grid gap-4 text-sm"
         >
            {data.listError && (
               <p role="alert" className="text-destructive">
                  {data.listError}
               </p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3">
               <TabsList aria-label="Agents">
                  <TabsTrigger value="installed">
                     Installed
                     <span className="text-xs text-muted-foreground">{data.agents.length}</span>
                  </TabsTrigger>
                  <TabsTrigger value="registry">ACP Registry</TabsTrigger>
                  <TabsTrigger value="custom">Add custom</TabsTrigger>
               </TabsList>
               {tab !== "custom" && (
                  <div className="relative w-56">
                     <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
                     <Input
                        aria-label="Filter Agents"
                        placeholder="Filter Agents"
                        value={filter}
                        onChange={(e) => setFilter(e.target.value)}
                        className="pl-8"
                     />
                  </div>
               )}
            </div>
            <TabsContent value="installed">
               <InstalledTable
                  agents={filterInstalled(data.agents, filter)}
                  filtered={!!filter.trim()}
                  registry={data.registry}
                  accounts={data.accounts.all}
                  installing={data.installing}
                  errors={data.errors}
                  onOpen={onOpen}
                  updates={updates}
               />
            </TabsContent>
            <TabsContent value="registry">
               <RegistryList
                  registry={data.registry}
                  filter={filter}
                  installing={data.installing}
                  errors={data.errors}
                  refreshing={data.refreshing}
                  refresh={data.refresh}
                  install={data.install}
               />
            </TabsContent>
            <TabsContent value="custom">
               <CustomAgentForm client={client} onAdded={data.added} />
            </TabsContent>
         </Tabs>
         {updates && <UpdatePrefsSection api={updates} agents={data.agents} />}
      </>
   );
}
