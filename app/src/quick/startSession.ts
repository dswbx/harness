import {
   type AgentAccountsInfo,
   type AgentInfo,
   type FrontendManifest,
   type HarnessClient,
   type SessionSummary,
   storedValue,
} from "@harness/api";
import { type AgentChoice, validAccount } from "../composer/agentChoices";
import { newestUsed, quickAgent } from "../composer/composer";

/**
 * Which Agent, Agent Account and Frontend a new Session starts with. One policy, three entry points:
 *
 * | entry point                    | Agent and account                                                     | Frontend                                      |
 * | ------------------------------ | --------------------------------------------------------------------- | --------------------------------------------- |
 * | Quick group's + (`startQuick`) | the quick default (`quick_agent` fixed), else the newest Session's, else the first | the one picked in its menu, else "chat", else the first |
 * | its Agent menu (unused draft)  | the one picked, else as the +                                         | the draft's                                   |
 * | Quick Overlay draft            | the one picked, else the quick default, else the last sent from the overlay (localStorage), else as the + | "chat", else the first |
 * | Composer dialog                | the Agent picked in the dialog, else as the + (its account follows the folder: `useComposerCatalog`) | the one picked in the dialog, else "chat", else the first |
 *
 * A preferred Agent that is no longer installed is skipped; an account the Agent no longer has gives its
 * default account. "Newest" counts every used Session (Sub Sessions too; never-used drafts are skipped)
 * and takes its account too. Quick Sessions have no folder, so no Folder Rule applies.
 */
export type StartPolicy = {
   agents: AgentInfo[];
   frontends: FrontendManifest[];
   /** For the "newest" fallback. */
   sessions?: SessionSummary[];
   /** Each Agent's accounts, to check a preferred account and find the default. Absent: no account. */
   accounts?: AgentAccountsInfo[];
   /** Tried in order (explicit pick, quick default, last used); the first still installed wins. */
   preferred?: (AgentChoice | null | undefined)[];
   /** Used as is (the Composer's pick is not checked against the list). */
   preferredFrontendId?: string | null;
   /** Without a usable preferred Agent: the newest Session's Agent, or just the first installed. */
   fallback: "newest" | "first";
};

export function pickStart(p: StartPolicy): {
   agent?: AgentInfo;
   accountId: string | null;
   frontendId?: string;
} {
   let agent: AgentInfo | undefined;
   let accountId: string | null = null;
   for (const c of p.preferred ?? []) {
      agent = c ? p.agents.find((a) => a.id === c.agentId) : undefined;
      if (agent) {
         accountId = c?.accountId ?? null;
         break;
      }
   }
   if (!agent && p.fallback === "newest") {
      const sessions = p.sessions ?? [];
      agent = quickAgent(sessions, p.agents);
      const newest = newestUsed(sessions);
      if (agent && newest?.agent_id === agent.id) accountId = newest.account_id ?? null;
   }
   agent ??= p.agents[0];
   const frontendId =
      p.preferredFrontendId || (p.frontends.find((f) => f.id === "chat") ?? p.frontends[0])?.id;
   return {
      agent,
      accountId: agent ? validAccount(p.accounts ?? [], agent.id, accountId) : null,
      frontendId,
   };
}

/** The quick default (`quick_agent` app setting): a fixed Agent and account, or `null` for last used. */
export function quickDefault(v: unknown): AgentChoice | null {
   if (typeof v !== "object" || v === null) return null;
   const q = v as { mode?: unknown; agent_id?: unknown; account_id?: unknown };
   if (q.mode !== "fixed" || typeof q.agent_id !== "string" || !q.agent_id) return null;
   return {
      agentId: q.agent_id,
      accountId: typeof q.account_id === "string" && q.account_id ? q.account_id : null,
   };
}

/** The Agent of the last Session sent from the overlay; the next draft starts with it. */
const AGENT_KEY = "harness.overlay.agent";

const agentStore = storedValue<string | null>({
   key: AGENT_KEY,
   scope: "app",
   parse: (raw) => raw,
   serialize: (v) => v ?? "",
   sync: false,
});

/** Its Agent Account (raw id; added later, so an older build ignores it). */
const accountStore = storedValue<string | null>({
   key: "harness.overlay.account",
   scope: "app",
   parse: (raw) => raw || null,
   serialize: (v) => v ?? "",
   sync: false,
});

export const savedAgent = (): string | null => agentStore.get();

/** The Agent and account last sent from the overlay; no account (an older build's): its default. */
export const savedChoice = (): AgentChoice | null => {
   const agentId = savedAgent();
   return agentId ? { agentId, accountId: accountStore.get() } : null;
};

/** A failed write: the next draft falls back to the newest Session's Agent. */
export const saveAgent = (id: string, accountId?: string | null) => {
   agentStore.set(id);
   if (accountId) accountStore.set(accountId);
   else accountStore.remove();
};

export type StartedQuick = {
   id: string;
   agent: AgentInfo;
   accountId: string | null;
   frontendId: string;
   agents: AgentInfo[];
   accounts: AgentAccountsInfo[];
};

/**
 * Creates a Quick Session by the policy. `null`: no Agent (or Frontend) is installed, nothing
 * was created. `sessions` are fetched when not given. `pick`: the Agent (and account) picked in a menu.
 * `frontendId`: the Frontend picked in the +'s menu; not checked against the list.
 */
export async function startQuickSession(
   client: HarnessClient,
   o: {
      sessions?: SessionSummary[];
      useSavedAgent?: boolean;
      pick?: AgentChoice;
      frontendId?: string;
   } = {},
): Promise<StartedQuick | null> {
   const [agents, frontends, sessions, accounts, quick] = await Promise.all([
      client.listAgents(),
      client.listFrontends(),
      o.sessions ?? client.listSessions(),
      // Without them the core picks the account.
      client.listAgentAccounts().catch((): AgentAccountsInfo[] => []),
      client.getAppSetting("quick_agent").catch(() => null),
   ]);
   const { agent, accountId, frontendId } = pickStart({
      agents,
      frontends,
      sessions,
      accounts,
      preferred: [o.pick, quickDefault(quick), o.useSavedAgent ? savedChoice() : null],
      preferredFrontendId: o.frontendId,
      fallback: "newest",
   });
   if (!agent || !frontendId) return null;
   const id = await client.createQuickSession({ agentId: agent.id, frontendId, accountId });
   return { id, agent, accountId, frontendId, agents, accounts };
}
