import type { AgentInfo, HarnessClient } from "@harness/api";
import {
   Breadcrumb,
   BreadcrumbItem,
   BreadcrumbLink,
   BreadcrumbList,
   BreadcrumbPage,
   BreadcrumbSeparator,
   Button,
   DropdownMenu,
   DropdownMenuContent,
   DropdownMenuItem,
   DropdownMenuSeparator,
   DropdownMenuTrigger,
   Spinner,
   Tabs,
   TabsContent,
   TabsList,
   TabsTrigger,
} from "@harness/ui";
import { CircleArrowUp, Ellipsis, Lock, LockOpen, RotateCcw, Trash2 } from "lucide-react";
import { useState } from "react";
import { AgentIcon } from "./AgentIcon";
import { AccountsTab } from "./detail/AccountsTab";
import { OverviewTab } from "./detail/OverviewTab";
import { SettingsTab } from "./detail/SettingsTab";
import { VersionsTab } from "./detail/VersionsTab";
import { registryEntry, registryId, updateFor } from "./status";
import { UpdateProgress } from "./UpdateProgress";
import type { AgentsData } from "./useAgentsData";
import type { AgentUpdatesApi } from "./useAgentUpdates";

/** The tabs of an Agent's detail page. */
export type DetailTab = "overview" | "accounts" | "settings" | "versions";

/** One installed Agent: breadcrumb back to the overview, header with update and more actions, tabs. */
export function AgentDetail({
   client,
   agent: a,
   data,
   tab,
   onTab,
   onBack,
   updates,
   version,
   onOpenSession,
}: {
   client: HarnessClient;
   agent: AgentInfo;
   data: AgentsData;
   tab: DetailTab;
   onTab: (t: DetailTab) => void;
   onBack: () => void;
   /** Update states and skipped versions; without them only the registry's version is offered. */
   updates?: AgentUpdatesApi;
   /** Bumps on AgentsChanged: the Settings tab reloads. */
   version?: number;
   /** Opens a Session (Settings closes): the Accounts tab's "Sign in". */
   onOpenSession?: (sessionId: string) => void;
}) {
   /** The account whose env rows the Settings tab shows first ("Edit in Settings" on a card). */
   const [envAccount, setEnvAccount] = useState<string | null>(null);
   // Only for the visit "Edit in Settings" starts: a later visit shows every row.
   if (tab !== "settings" && envAccount !== null) setEnvAccount(null);
   const accounts = data.accounts.of(a.id);
   const reg = registryEntry(a, data.registry);
   const update = updateFor(a, data.registry);
   const regId = registryId(a);
   const key = regId ?? a.id;
   const held = !!a.install?.held;
   const previous = a.install?.previous;
   const busy = data.installing.has(key);
   const listed = updates?.of(a.id);
   const job = listed && !listed.skipped && listed.state.type !== "available" ? listed : null;
   const hold = (on: boolean) => void data.act(key, () => client.holdAgentVersion(a.id, on));
   const rollback = () => void data.act(key, () => client.rollbackAgent(a.id));
   const source =
      a.source?.type === "registry"
         ? ["ACP Registry", reg?.install_method].filter(Boolean).join(" · ")
         : "Custom Agent";

   return (
      <div className="grid gap-5 text-sm">
         <Breadcrumb>
            <BreadcrumbList>
               <BreadcrumbItem>
                  <BreadcrumbLink asChild>
                     <button type="button" onClick={onBack}>
                        Agents
                     </button>
                  </BreadcrumbLink>
               </BreadcrumbItem>
               <BreadcrumbSeparator />
               <BreadcrumbItem>
                  <BreadcrumbPage>{a.name}</BreadcrumbPage>
               </BreadcrumbItem>
            </BreadcrumbList>
         </Breadcrumb>

         <div className="flex items-center gap-3">
            <AgentIcon icon={a.icon} name={a.name} className="size-10" />
            <div className="min-w-0 flex-1">
               <h2 className="truncate text-lg font-semibold">{a.name}</h2>
               <p className="truncate text-muted-foreground">
                  {a.version && <span className="font-mono text-xs">v{a.version} · </span>}
                  {source}
                  {held && " · held"}
               </p>
            </div>
            {job && updates ? (
               <UpdateProgress update={job} api={updates} />
            ) : (
               update &&
               !held &&
               !listed?.skipped && (
                  <Button disabled={busy} onClick={() => void data.install(update.id)}>
                     {busy ? <Spinner /> : <CircleArrowUp />} Update to v{update.version}
                  </Button>
               )
            )}
            <DropdownMenu>
               <DropdownMenuTrigger asChild>
                  <Button size="icon" variant="outline" aria-label="More actions">
                     <Ellipsis />
                  </Button>
               </DropdownMenuTrigger>
               <DropdownMenuContent align="end">
                  {regId && (
                     <DropdownMenuItem onSelect={() => hold(!held)}>
                        {held ? <LockOpen /> : <Lock />}
                        {held ? "Release hold" : "Hold this version"}
                     </DropdownMenuItem>
                  )}
                  {previous && (
                     <DropdownMenuItem onSelect={rollback}>
                        <RotateCcw /> Roll back to v{previous.version}
                     </DropdownMenuItem>
                  )}
                  {(regId || previous) && <DropdownMenuSeparator />}
                  <DropdownMenuItem
                     className="text-destructive focus:text-destructive"
                     onSelect={() => data.askRemove(a)}
                  >
                     <Trash2 /> Remove
                  </DropdownMenuItem>
               </DropdownMenuContent>
            </DropdownMenu>
         </div>

         {data.errors[key] && (
            <p role="alert" className="text-destructive">
               {data.errors[key]}
            </p>
         )}

         <Tabs value={tab} onValueChange={(v) => onTab(v as DetailTab)} className="grid gap-5">
            <TabsList variant="line" aria-label={`${a.name} details`}>
               <TabsTrigger value="overview">Overview</TabsTrigger>
               <TabsTrigger value="accounts">
                  Accounts
                  {accounts && (
                     <span className="text-xs text-muted-foreground tabular-nums">
                        {accounts.accounts.length}
                     </span>
                  )}
               </TabsTrigger>
               <TabsTrigger value="settings">Settings</TabsTrigger>
               <TabsTrigger value="versions">Versions</TabsTrigger>
            </TabsList>
            <TabsContent value="overview">
               <OverviewTab client={client} agent={a} registry={reg} />
            </TabsContent>
            <TabsContent value="accounts">
               <AccountsTab
                  client={client}
                  agent={a}
                  info={accounts}
                  onApply={data.accounts.apply}
                  onEditValues={(id) => {
                     setEnvAccount(id);
                     onTab("settings");
                  }}
                  onOpenSession={onOpenSession}
               />
            </TabsContent>
            <TabsContent value="settings">
               <SettingsTab
                  client={client}
                  agent={a}
                  version={version}
                  accounts={accounts?.accounts}
                  envAccount={envAccount}
               />
            </TabsContent>
            <TabsContent value="versions">
               <VersionsTab
                  agent={a}
                  onHold={regId ? hold : undefined}
                  onRollback={rollback}
                  skipped={regId ? (updates?.updates?.skipped[a.id] ?? []) : undefined}
                  onUnskip={(v) => void updates?.skip(a.id, v, false)}
               />
            </TabsContent>
         </Tabs>
      </div>
   );
}
