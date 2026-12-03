import { type AgentAccountsInfo, errText, type HarnessClient } from "@harness/api";
import { useCallback, useEffect, useState } from "react";

/**
 * Every Agent's accounts and Folder Rules (`ListAgentAccounts`), reloaded on `AgentsChanged`. `null`
 * until the first list arrives. `apply` takes the list a change Command returned.
 */
export function useAgentAccounts(client: HarnessClient) {
   const [all, setAll] = useState<AgentAccountsInfo[] | null>(null);
   const [error, setError] = useState<string | null>(null);

   const load = useCallback(
      () =>
         client.listAgentAccounts().then(
            (a) => {
               setAll(a);
               setError(null);
            },
            (e) => setError(errText(e)),
         ),
      [client],
   );

   useEffect(() => {
      let stop = false;
      let unsub: (() => void) | undefined;
      client
         .subscribeApp((e) => {
            if (e.type === "AgentsChanged" && !stop) void load();
         })
         .then((u) => (stop ? u() : (unsub = u)))
         .catch(() => {}); // useSessions reports a failed subscription
      void load();
      return () => {
         stop = true;
         unsub?.();
      };
   }, [client, load]);

   return {
      all,
      error,
      /** One Agent's accounts and rules, once loaded. */
      of: (agentId: string) => all?.find((x) => x.agent_id === agentId),
      /** Takes the list a change Command returned. */
      apply: setAll,
      reload: load,
   };
}
