import {
   type AgentInfo,
   errText,
   type HarnessClient,
   isCommandError,
   type RegistryAgent,
} from "@harness/api";
import { useCallback, useEffect, useState } from "react";
import { useAgentAccounts } from "./useAgentAccounts";

/**
 * The Agents panel's data: installed Agents, the ACP Registry, install state and per-Agent errors, and the
 * "install unverified?" and "remove?" questions, and every Agent's accounts. Errors are keyed by registry id (Custom Agents: Agent id).
 */
export function useAgentsData({
   client,
   onChanged,
   version,
}: {
   client: HarnessClient;
   /** Called after the installed list changed. */
   onChanged?: () => void;
   /** Bumps when the core reports AgentsChanged: reloads the lists. */
   version: number;
}) {
   const [agents, setAgents] = useState<AgentInfo[]>([]);
   const [registry, setRegistry] = useState<RegistryAgent[]>([]);
   const [refreshing, setRefreshing] = useState(false);
   const [installing, setInstalling] = useState<Set<string>>(new Set());
   const [errors, setErrors] = useState<Record<string, string>>({});
   const [listError, setListError] = useState<string | null>(null);
   const [unverified, setUnverified] = useState<{ id: string; name: string } | null>(null);
   const [toRemove, setToRemove] = useState<AgentInfo | null>(null);
   const [removeError, setRemoveError] = useState<string | null>(null);
   const accounts = useAgentAccounts(client);

   const load = useCallback(
      async (refresh: boolean) => {
         setListError(null);
         try {
            const [a, r] = await Promise.all([client.listAgents(), client.listRegistry(refresh)]);
            setAgents(a);
            setRegistry(r);
         } catch (e) {
            setListError(errText(e));
         }
      },
      [client],
   );

   useEffect(() => {
      void load(false);
   }, [load, version]);

   const refresh = async () => {
      setRefreshing(true);
      await load(true);
      setRefreshing(false);
   };

   const install = async (id: string, allowUnverified = false) => {
      setInstalling((s) => new Set(s).add(id));
      setErrors((e) => ({ ...e, [id]: "" }));
      try {
         await client.installAgent(id, allowUnverified);
         await load(false);
         onChanged?.();
      } catch (e) {
         const message = errText(e);
         if (!allowUnverified && isCommandError(e, "policy_denied")) {
            // Ask before retrying without a checksum to verify against.
            setUnverified({ id, name: registry.find((r) => r.id === id)?.name ?? id });
         } else {
            setErrors((x) => ({ ...x, [id]: message }));
         }
      } finally {
         setInstalling((s) => {
            const n = new Set(s);
            n.delete(id);
            return n;
         });
      }
   };

   const act = async (key: string, run: () => Promise<unknown>) => {
      setErrors((e) => ({ ...e, [key]: "" }));
      try {
         await run();
         await load(false);
         onChanged?.();
      } catch (e) {
         setErrors((x) => ({ ...x, [key]: errText(e) }));
      }
   };

   /** Removes the Agent asked about; true when it was removed. */
   const remove = async (): Promise<boolean> => {
      if (!toRemove) return false;
      try {
         await client.removeAgent(toRemove.id);
         setToRemove(null);
         await load(false);
         onChanged?.();
         return true;
      } catch (e) {
         setRemoveError(errText(e));
         return false;
      }
   };

   return {
      agents,
      registry,
      /** Accounts and Folder Rules of every Agent. */
      accounts,
      refreshing,
      installing,
      errors,
      listError,
      refresh,
      install,
      act,
      /** Reloads after a Custom Agent was added. */
      added: async () => {
         await load(false);
         onChanged?.();
      },
      unverified,
      cancelUnverified: () => setUnverified(null),
      installUnverified: () => {
         const id = unverified?.id;
         setUnverified(null);
         if (id) void install(id, true);
      },
      toRemove,
      removeError,
      /** Asks to remove this Agent. */
      askRemove: (a: AgentInfo) => {
         setToRemove(a);
         setRemoveError(null);
      },
      cancelRemove: () => setToRemove(null),
      remove,
   };
}

export type AgentsData = ReturnType<typeof useAgentsData>;
