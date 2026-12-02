import {
   type AgentAccountsInfo,
   type AgentInfo,
   errText,
   type FrontendManifest,
   type HarnessClient,
   type McpServerDef,
   type SessionSummary,
} from "@harness/api";
import { useEffect, useRef, useState } from "react";
import { pickStart } from "../quick/startSession";
import { accountsOf } from "./agentChoices";

const start = (
   agents: AgentInfo[],
   frontends: FrontendManifest[],
   sessions: SessionSummary[],
   agent: string,
   frontend: string,
) => ({
   agents,
   frontends,
   sessions,
   preferred: [{ agentId: agent, accountId: null }],
   preferredFrontendId: frontend,
   fallback: "newest" as const,
});

/** Wait after a folder change before asking which account its Folder Rules pick. */
const RESOLVE_MS = 200;

/**
 * What a new Session can pick from: Agents (with their Agent Accounts), Frontends and MCP servers,
 * reloaded while the Composer is open. The account follows the folder (its Folder Rules, else the
 * default) until one is picked by hand.
 */
export function useComposerCatalog({
   client,
   isOpen,
   agentsVersion,
   mcpVersion,
   sessions,
   folder,
   setError,
}: {
   client: HarnessClient;
   isOpen: boolean;
   /** Bump to reload the Agent list (after installs/removals). */
   agentsVersion: number;
   /** Bump to reload the MCP Library. */
   mcpVersion: number;
   /** For the newest Session's Agent; read when the lists load, not a reload trigger. */
   sessions: SessionSummary[];
   /** The Session's folder, for the Folder Rules; empty or null: none. */
   folder?: string | null;
   setError: (e: string | null) => void;
}) {
   const sessionsRef = useRef(sessions);
   sessionsRef.current = sessions;
   const [agents, setAgents] = useState<AgentInfo[]>([]);
   const [accounts, setAccounts] = useState<AgentAccountsInfo[]>([]);
   const [frontends, setFrontends] = useState<FrontendManifest[]>([]);
   const [agentId, setAgentId] = useState("");
   const [frontendId, setFrontendId] = useState("");
   const [mcpServers, setMcpServers] = useState<McpServerDef[]>([]);
   const [mcpIds, setMcpIds] = useState<string[]>([]);
   /** The account picked by hand; null: it follows the folder. */
   const [handAccount, setHandAccount] = useState<string | null>(null);
   /** The account the Folder Rules gave, and for which Agent and folder. */
   const [resolved, setResolved] = useState<{ for: string; accountId: string } | null>(null);
   // The Composer stays mounted: each open starts with the account following the folder again
   // (the rules may have changed meanwhile).
   const [wasOpen, setWasOpen] = useState(isOpen);
   if (wasOpen !== isOpen) {
      setWasOpen(isOpen);
      if (isOpen) {
         setHandAccount(null);
         setResolved(null);
      }
   }

   // biome-ignore lint/correctness/useExhaustiveDependencies: setError is a stable state setter
   useEffect(() => {
      if (!isOpen) return;
      void Promise.all([
         client.listAgents(),
         client.listFrontends(),
         // Without them the core picks the account.
         client.listAgentAccounts().catch((): AgentAccountsInfo[] => []),
      ])
         .then(([a, f, acc]) => {
            setAgents(a);
            setFrontends(f);
            setAccounts(acc);
            // Keeps what is picked; else the newest Session's Agent, else the first.
            setAgentId(
               (cur) => pickStart(start(a, f, sessionsRef.current, cur, "")).agent?.id ?? "",
            );
            setFrontendId(
               (cur) => pickStart(start(a, f, sessionsRef.current, "", cur)).frontendId ?? "",
            );
         })
         .catch((e) => setError(errText(e)));
   }, [isOpen, client, agentsVersion]);

   // A hand-picked account that is gone follows the folder again.
   const byHand =
      handAccount && accountsOf(accounts, agentId).some((a) => a.id === handAccount)
         ? handAccount
         : null;
   const target = `${agentId}\u0000${folder ?? ""}`;
   // biome-ignore lint/correctness/useExhaustiveDependencies: target is agentId and folder; agentsVersion reloads (rules may change)
   useEffect(() => {
      if (!isOpen || !agentId || byHand) return;
      let stop = false;
      const t = setTimeout(() => {
         client.resolveAgentAccount(agentId, folder || null).then(
            (accountId) => !stop && setResolved({ for: target, accountId }),
            // Unknown: the core resolves it when the Session is created.
            () => {},
         );
      }, RESOLVE_MS);
      return () => {
         stop = true;
         clearTimeout(t);
      };
   }, [isOpen, client, agentId, folder, byHand, agentsVersion]);

   /**
    * Picks an Agent; with `accountId` that account by hand, else its account follows the folder.
    */
   const pickAgent = (id: string, accountId?: string | null) => {
      setAgentId(id);
      setHandAccount(accountId ?? null);
   };

   // biome-ignore lint/correctness/useExhaustiveDependencies: setError is a stable state setter
   useEffect(() => {
      if (!isOpen) return;
      void client
         .listMcpServers()
         .then((l) => {
            setMcpServers(l);
            setMcpIds((cur) => cur.filter((id) => l.some((s) => s.id === id)));
         })
         .catch((e) => {
            setMcpServers([]);
            setError(`Could not load MCP servers: ${errText(e)}`);
         });
   }, [isOpen, client, mcpVersion]);

   return {
      agents,
      accounts,
      frontends,
      agentId,
      /** By hand, or what the Folder Rules gave for this Agent and folder; null while that loads. */
      accountId: byHand ?? (resolved?.for === target ? resolved.accountId : null),
      accountByHand: !!byHand,
      pickAgent,
      frontendId,
      setFrontendId,
      mcpServers,
      mcpIds,
      setMcpIds,
   };
}
