import type {
   AgentAccountsInfo,
   AgentInfo,
   AgentSwitch,
   FrontendManifest,
   HarnessClient,
   SessionSummary,
} from "@harness/api";
import { useEffect, useMemo, useRef, useState } from "react";
import {
   type AgentChoice,
   choiceRows,
   currentKey,
   parseChoice,
   switchEntries,
} from "../composer/agentChoices";
import { discardEmpty } from "../sessions/forgetGone";
import { startQuickSession } from "./startSession";

/**
 * The Quick Session lifecycle (ADR 0020): `startQuick` starts one without a dialog (or stays on one that
 * is still unused), with the Frontend picked in the +'s menu (`frontends`); leaving a Quick Session lets the core remove it if it is still unused. `agentSwitch`:
 * the selected Quick Session is still unused, so its prompt box offers the Agent > model menu, as in the
 * Quick Overlay; picking another Agent replaces it.
 */
export function useQuickLifecycle({
   client,
   sessions,
   selected,
   setSelected,
   setComposer,
   refresh,
   report,
   agentsVersion = 0,
}: {
   client: HarnessClient;
   sessions: SessionSummary[];
   selected: string | null;
   setSelected: (id: string | null) => void;
   setComposer: (open: boolean) => void;
   refresh: () => Promise<unknown>;
   report: (title: string, e: unknown) => void;
   /** Bumped when Agents were added or removed: the menu reloads them. */
   agentsVersion?: number;
}) {
   const current = sessions.find((s) => s.id === selected);
   const draft = current?.quick && current.unused ? current : undefined;

   /** Creates a Quick Session (with `pick` and `frontendId`, else by the policy), selects it and refreshes. */
   const start = async (pick?: AgentChoice, frontendId?: string) => {
      try {
         const started = await startQuickSession(client, { sessions, pick, frontendId });
         // No Agent yet: the Composer offers to open the Agents settings.
         if (!started) return setComposer(true);
         setSelected(started.id);
         // A picked Agent: start it now, so its models show in the menu.
         if (pick)
            client
               .sessionApi(started.id)
               .warmUp()
               .catch(() => {});
         await refresh();
      } catch (e) {
         report("Could not start a Quick Session", e);
      }
   };
   /**
    * The Quick group's + (or a Frontend in its menu): no dialog. Stays on a Quick Session that is still
    * unused, unless another Frontend was picked (leaving the draft discards it, below).
    */
   const startQuick = async (frontendId?: string) => {
      if (draft && (!frontendId || frontendId === draft.frontend_id)) return;
      await start(undefined, frontendId);
   };

   // For the +'s menu: one entry per installed Frontend.
   const [frontends, setFrontends] = useState<FrontendManifest[]>([]);
   useEffect(() => {
      let stop = false;
      client.listFrontends().then(
         (f) => !stop && setFrontends(f),
         () => {},
      );
      return () => {
         stop = true;
      };
   }, [client]);

   const [agents, setAgents] = useState<AgentInfo[]>([]);
   const [accounts, setAccounts] = useState<AgentAccountsInfo[]>([]);
   const hasDraft = !!draft;
   // biome-ignore lint/correctness/useExhaustiveDependencies: agentsVersion reloads the list
   useEffect(() => {
      if (!hasDraft) return;
      let stop = false;
      Promise.all([
         client.listAgents(),
         client.listAgentAccounts().catch((): AgentAccountsInfo[] => []),
      ]).then(
         ([a, acc]) => {
            if (stop) return;
            setAgents(a);
            setAccounts(acc);
         },
         () => {},
      );
      return () => {
         stop = true;
      };
   }, [client, hasDraft, agentsVersion]);

   // Latest `start` for the memoized switch (it closes over `sessions`).
   const startRef = useRef(start);
   startRef.current = start;
   const draftAgent = draft?.agent_id;
   const draftAccount = draft?.account_id ?? null;
   const draftFrontend = draft?.frontend_id;
   const agentSwitch = useMemo<AgentSwitch | undefined>(() => {
      if (!draftAgent || agents.length === 0) return undefined;
      const current = currentKey(accounts, draftAgent, draftAccount);
      return {
         agents: switchEntries(choiceRows(agents, accounts)),
         current,
         // Leaving the old draft discards it (below).
         onPick: (key) => {
            // Keeps the draft's Frontend.
            if (key !== current) void startRef.current(parseChoice(key), draftFrontend);
         },
      };
   }, [draftAgent, draftAccount, draftFrontend, agents, accounts]);

   // Leaving a Quick Session: the core removes it if it is still unused.
   const leaving = useRef(selected);
   useEffect(() => {
      const prev = leaving.current;
      leaving.current = selected;
      if (!prev || prev === selected) return;
      if (!sessions.find((s) => s.id === prev)?.quick) return;
      discardEmpty(client, prev)
         .then(refresh)
         .catch((e) => report("Could not remove the empty Quick Session", e));
   }, [selected]);
   return { startQuick, agentSwitch, frontends };
}
