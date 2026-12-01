import type { AgentAccountsInfo, AgentInfo } from "@harness/api";
import { Button, cn } from "@harness/ui";
import { Check, Plus } from "lucide-react";
import { AgentIcon } from "../settings/agents/AgentIcon";
import { accountsOf, type ChoiceRow, choiceRows, validAccount } from "./agentChoices";
import { matchesWords } from "./composer";
import { FieldButton, Picker, type PickItem } from "./Picker";
import { Label } from "./parts";

const version = (a: AgentInfo) =>
   a.version && <span className="shrink-0 text-xs text-muted-foreground">v{a.version}</span>;

/**
 * The Agent and its Agent Account in one pick. An Agent with one account is one row ("Name · Account",
 * or "Name" with only the implicit account); one with 2+ is a group with a row per account.
 */
export function AgentField({
   agents,
   accounts,
   agentId,
   accountId,
   accountByHand,
   onPick,
   agentOpen,
   setAgentOpen,
   agentQuery,
   setAgentQuery,
   onManageAgents,
}: {
   agents: AgentInfo[];
   accounts: AgentAccountsInfo[];
   agentId: string;
   /** null: not known yet (the Agent's default shows). */
   accountId: string | null;
   /** The account was picked by hand (else the Folder Rules picked it). */
   accountByHand: boolean;
   /** `accountId`: a row of a group (picked by hand); null: an Agent's single row. */
   onPick: (agentId: string, accountId: string | null) => void;
   agentOpen: boolean;
   setAgentOpen: (o: boolean) => void;
   agentQuery: string;
   setAgentQuery: (q: string) => void;
   onManageAgents?: () => void;
}) {
   // ---- Agent list
   const agent = agents.find((a) => a.id === agentId);
   const shownAccount = agent ? validAccount(accounts, agent.id, accountId) : null;
   const account = agent
      ? accountsOf(accounts, agent.id).find((a) => a.id === shownAccount)
      : undefined;
   const rows = choiceRows(agents, accounts).filter((r) =>
      matchesWords(agentQuery, r.agent.name, r.agent.id, r.account?.name ?? ""),
   );
   const hint = (r: ChoiceRow) =>
      r.account?.auth === "needs_sign_in"
         ? "Sign in"
         : r.group && r.account?.id === shownAccount && !accountByHand && !r.account.is_default
           ? "rule"
           : r.group && r.account?.is_default
             ? "default"
             : null;
   const agentItems: PickItem[] = [
      ...rows.map((r, i): PickItem => {
         const selected = r.agent.id === agentId && (!r.group || r.account?.id === shownAccount);
         const h = hint(r);
         return {
            key: r.key,
            selected,
            section: r.group,
            sectionContent: r.group && (
               <>
                  <AgentIcon
                     icon={r.agent.icon}
                     name={r.agent.name}
                     className="size-4 text-[9px]"
                  />
                  <span className="min-w-0 flex-1 truncate">{r.group}</span>
                  {version(r.agent)}
               </>
            ),
            // Single rows after the groups.
            separated: !r.group && !!rows[i - 1]?.group,
            onSelect: () => {
               onPick(r.agent.id, r.group ? (r.account?.id ?? null) : null);
               setAgentOpen(false);
               setAgentQuery("");
            },
            content: (
               <>
                  {r.group ? (
                     <span className="size-5 shrink-0" />
                  ) : (
                     <AgentIcon
                        icon={r.agent.icon}
                        name={r.agent.name}
                        className="size-5 text-xs"
                     />
                  )}
                  <span className="min-w-0 flex-1 truncate">{r.name}</span>
                  {h && <span className="shrink-0 text-xs text-muted-foreground">{h}</span>}
                  {!r.group && version(r.agent)}
                  <Check className={cn("size-4 shrink-0 text-primary", !selected && "invisible")} />
               </>
            ),
         };
      }),
      ...(onManageAgents
         ? [
              {
                 key: "manage",
                 separated: true,
                 onSelect: () => {
                    setAgentOpen(false);
                    setAgentQuery("");
                    onManageAgents();
                 },
                 content: (
                    <>
                       <Plus className="size-4 shrink-0 text-muted-foreground" />
                       <span>Install or manage Agents…</span>
                    </>
                 ),
              },
           ]
         : []),
   ];

   return (
      <div className="grid gap-2">
         <Label>Agent</Label>
         {agents.length === 0 ? (
            <div className="flex h-9 items-center gap-2 rounded-md border pl-3 pr-1">
               <span className="flex-1 text-muted-foreground">No Agents installed yet</span>
               {onManageAgents && (
                  <Button size="sm" variant="ghost" className="h-7" onClick={onManageAgents}>
                     Open Agents
                  </Button>
               )}
            </div>
         ) : (
            <Picker
               label="Agents"
               open={agentOpen}
               onOpenChange={(o) => {
                  setAgentOpen(o);
                  if (!o) setAgentQuery("");
               }}
               search={
                  agents.length > 6
                     ? {
                          value: agentQuery,
                          onChange: setAgentQuery,
                          placeholder: "Filter Agents",
                       }
                     : undefined
               }
               items={agentItems}
               trigger={
                  <FieldButton
                     icon={
                        agent ? (
                           <AgentIcon
                              icon={agent.icon}
                              name={agent.name}
                              className="size-4 text-[10px]"
                           />
                        ) : null
                     }
                     title={
                        agent &&
                        (account && !account.implicit
                           ? `${agent.name} · ${account.name}`
                           : agent.name)
                     }
                     subtitle={agent?.version ? `v${agent.version}` : undefined}
                     placeholder="Pick an Agent"
                  />
               }
            />
         )}
      </div>
   );
}
