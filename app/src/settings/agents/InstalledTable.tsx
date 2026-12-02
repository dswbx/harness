import type { AgentAccountsInfo, AgentInfo, RegistryAgent } from "@harness/api";
import {
   Badge,
   cn,
   Spinner,
   Table,
   TableBody,
   TableCell,
   TableHead,
   TableHeader,
   TableRow,
} from "@harness/ui";
import { ArrowUp, ChevronRight } from "lucide-react";
import { AgentIcon } from "./AgentIcon";
import { type AgentStatusKind, agentStatus, registryEntry, registryId, updateFor } from "./status";
import { UpdateProgress } from "./UpdateProgress";
import type { AgentUpdatesApi } from "./useAgentUpdates";

const dot: Record<AgentStatusKind, string> = {
   ready: "bg-emerald-500",
   check_passed: "bg-emerald-500",
   needs_sign_in: "bg-amber-500",
   check_failed: "bg-destructive",
   unchecked: "bg-muted-foreground/50",
};

/** The installed Agents: one row each, a click opens its detail page. */
export function InstalledTable({
   agents,
   filtered,
   registry,
   accounts,
   installing,
   errors,
   onOpen,
   updates,
}: {
   agents: AgentInfo[];
   /** A filter is set: an empty table says "No Agents match". */
   filtered: boolean;
   registry: RegistryAgent[];
   /** Every Agent's accounts (count and sign-in status); null while loading. */
   accounts?: AgentAccountsInfo[] | null;
   installing: Set<string>;
   errors: Record<string, string>;
   onOpen: (agentId: string) => void;
   /** Update states (waiting, downloading, ...); without them only the available update shows. */
   updates?: AgentUpdatesApi;
}) {
   return (
      <Table className="table-fixed">
         <TableHeader>
            <TableRow className="hover:bg-transparent">
               <TableHead>Agent</TableHead>
               <TableHead className="w-24">Accounts</TableHead>
               <TableHead className="w-60">Version</TableHead>
               <TableHead className="w-40">Status</TableHead>
               <TableHead className="w-10">
                  <span className="sr-only">Open</span>
               </TableHead>
            </TableRow>
         </TableHeader>
         <TableBody>
            {agents.length === 0 && (
               <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={5} className="text-xs text-muted-foreground">
                     {filtered ? "No Agents match." : "No Agents installed yet."}
                  </TableCell>
               </TableRow>
            )}
            {agents.map((a) => {
               const reg = registryEntry(a, registry);
               const update = updateFor(a, registry);
               const key = registryId(a) ?? a.id;
               const own = accounts?.find((x) => x.agent_id === a.id)?.accounts;
               const status = agentStatus(a, own);
               const held = !!a.install?.held;
               const listed = updates?.of(a.id);
               // A skipped version shows nothing; an available one keeps the badge below.
               const job =
                  listed && !listed.skipped && listed.state.type !== "available" ? listed : null;
               return (
                  <TableRow key={a.id} className="cursor-pointer" onClick={() => onOpen(a.id)}>
                     <TableCell>
                        <div className="flex min-w-0 items-center gap-3">
                           <AgentIcon icon={a.icon} name={a.name} />
                           <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                 {/* The keyboard target of the row. */}
                                 <button
                                    type="button"
                                    className="truncate rounded-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                    onClick={(e) => {
                                       e.stopPropagation();
                                       onOpen(a.id);
                                    }}
                                 >
                                    {a.name}
                                 </button>
                                 <Badge variant="secondary">
                                    {a.source?.type === "registry" ? "Registry" : "Custom"}
                                 </Badge>
                              </div>
                              {errors[key] ? (
                                 <p
                                    role="alert"
                                    title={errors[key]}
                                    className="truncate text-xs text-destructive"
                                 >
                                    {errors[key]}
                                 </p>
                              ) : (
                                 <p
                                    className="truncate text-xs text-muted-foreground"
                                    title={
                                       a.source?.type === "registry"
                                          ? undefined
                                          : [a.command, ...a.args].join(" ")
                                    }
                                 >
                                    {a.source?.type === "registry" ? (
                                       (reg?.install_method ?? "Not in the registry")
                                    ) : (
                                       <span className="font-mono">
                                          {[a.command, ...a.args].join(" ")}
                                       </span>
                                    )}
                                 </p>
                              )}
                           </div>
                        </div>
                     </TableCell>
                     <TableCell className="tabular-nums">{own ? own.length : "–"}</TableCell>
                     <TableCell>
                        <div className="flex min-w-0 flex-col items-start">
                           <span className="h-4 font-mono text-xs leading-4">
                              {a.version ? `v${a.version}` : "–"}
                           </span>
                           {/* Fixed-height slot: every state fits, so rows never change height. */}
                           <div className="flex h-6 w-full min-w-0 items-center">
                              {job && updates ? (
                                 <UpdateProgress update={job} api={updates} />
                              ) : installing.has(key) ? (
                                 <span className="flex items-center gap-1 text-xs text-muted-foreground">
                                    <Spinner /> Updating
                                 </span>
                              ) : held ? (
                                 <Badge variant="outline">Held</Badge>
                              ) : (
                                 update &&
                                 !listed?.skipped && (
                                    <Badge variant="secondary">
                                       <ArrowUp className="size-3" />v{update.version}
                                    </Badge>
                                 )
                              )}
                           </div>
                        </div>
                     </TableCell>
                     <TableCell>
                        <span className="flex items-center gap-2 whitespace-nowrap">
                           <span className={cn("size-2 shrink-0 rounded-full", dot[status.kind])} />
                           <span className="truncate" title={status.label}>
                              {status.label}
                           </span>
                        </span>
                     </TableCell>
                     <TableCell className="text-muted-foreground">
                        <ChevronRight className="size-4" />
                     </TableCell>
                  </TableRow>
               );
            })}
         </TableBody>
      </Table>
   );
}
