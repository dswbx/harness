import type { AccountInfo, AgentAccountsInfo, AgentInfo, AgentSwitch } from "@harness/api";

/** An Agent and one of its Agent Accounts (`null`: no account known, the core picks one). */
export type AgentChoice = { agentId: string; accountId: string | null };

const SEP = "\u0000";

/**
 * The opaque key of one pick (an `AgentSwitch` entry): the Agent id, plus `\0` and the account id
 * for an Agent with 2+ accounts.
 */
export const choiceKey = (agentId: string, accountId?: string | null): string =>
   accountId ? `${agentId}${SEP}${accountId}` : agentId;

export function parseChoice(key: string): AgentChoice {
   const i = key.indexOf(SEP);
   return i < 0
      ? { agentId: key, accountId: null }
      : { agentId: key.slice(0, i), accountId: key.slice(i + 1) || null };
}

/** An Agent's accounts; empty when not known (no list loaded). */
export const accountsOf = (all: AgentAccountsInfo[], agentId: string): AccountInfo[] =>
   all.find((a) => a.agent_id === agentId)?.accounts ?? [];

/** `accountId` when the Agent still has it, else its default account, else `null` (none known). */
export function validAccount(
   all: AgentAccountsInfo[],
   agentId: string,
   accountId?: string | null,
): string | null {
   const list = accountsOf(all, agentId);
   if (accountId && list.some((a) => a.id === accountId)) return accountId;
   return (list.find((a) => a.is_default) ?? list[0])?.id ?? null;
}

/** One row of an Agent picker: an Agent with one account, or one account of an Agent with 2+. */
export type ChoiceRow = {
   key: string;
   agent: AgentInfo;
   /** `null`: the Agent's accounts are not known. */
   account: AccountInfo | null;
   /** The Agent's name, for the rows of an Agent with 2+ accounts. */
   group?: string;
   /** "Name · Account", just "Name" with only the implicit account, or the account name in a group. */
   name: string;
};

/** Rows for every Agent: Agents with 2+ accounts first, one group each, then one row per other Agent. */
export function choiceRows(agents: AgentInfo[], all: AgentAccountsInfo[]): ChoiceRow[] {
   const groups: ChoiceRow[] = [];
   const singles: ChoiceRow[] = [];
   for (const agent of agents) {
      const list = accountsOf(all, agent.id);
      if (list.length > 1) {
         for (const account of list)
            groups.push({
               key: choiceKey(agent.id, account.id),
               agent,
               account,
               group: agent.name,
               name: account.name,
            });
      } else {
         const account = list[0] ?? null;
         singles.push({
            key: agent.id,
            agent,
            account,
            name: account && !account.implicit ? `${agent.name} · ${account.name}` : agent.name,
         });
      }
   }
   return [...groups, ...singles];
}

/** The key of the row for this Agent and account (its default account when `accountId` is gone). */
export function currentKey(
   all: AgentAccountsInfo[],
   agentId: string,
   accountId?: string | null,
): string {
   return accountsOf(all, agentId).length > 1
      ? choiceKey(agentId, validAccount(all, agentId, accountId))
      : agentId;
}

/** The entries of an `AgentSwitch` menu (no versions or badges). */
export const switchEntries = (rows: ChoiceRow[]): AgentSwitch["agents"] =>
   rows.map((r) =>
      r.group ? { id: r.key, name: r.name, group: r.group } : { id: r.key, name: r.name },
   );
