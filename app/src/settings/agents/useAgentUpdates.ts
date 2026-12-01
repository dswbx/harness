import type { AgentUpdates, HarnessClient, UpdatePrefs } from "@harness/api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAnnounce, useReportError } from "../../platform/toast";
import {
   countedUpdates,
   freshUpdates,
   prefsOf,
   toasts,
   updateNames,
   waitingUpdates,
} from "./updates";

const FOUND = "agent-updates";
const WAITING = "agent-updates-waiting";

/**
 * Agent updates for the whole window (mounted once in `Shell`): the core's snapshot kept current by
 * `AgentUpdatesChanged`, the counts, the actions, and the toasts. `count` (banner, nav badge): not held,
 * not skipped, not just updated. `fresh` (gear dot, toast): `count` entries that are available and not
 * "Later". A check that found new updates announces once ("Agent updates · N"), when the notify pref asks
 * for a toast; an "Update all" that has to wait for working Sessions announces that once too.
 */
export function useAgentUpdates(
   client: HarnessClient,
   /** Opens Settings › Agents (the toast's Review). */
   onReview: () => void,
) {
   const [updates, setUpdates] = useState<AgentUpdates | null>(null);
   const report = useReportError();
   const { announce, withdraw } = useAnnounce();
   const live = useRef({ updates, onReview });
   live.current = { updates, onReview };
   /** The Agents an "Update all" queued, until one waits for working Sessions (announced once) or all ran. */
   const watchWait = useRef<{ ids: Set<string>; queued: boolean } | null>(null);

   const run = useCallback(
      async (what: string, call: () => Promise<AgentUpdates>) => {
         try {
            setUpdates(await call());
         } catch (e) {
            report(what, e);
         }
      },
      [report],
   );

   const update = useCallback(
      (ids: string[], now = false) =>
         run("Could not update Agents", () => client.updateAgents(ids, now)),
      [client, run],
   );
   const updateAll = useCallback(() => {
      const ids = countedUpdates(live.current.updates).map((x) => x.agent_id);
      if (!ids.length) return Promise.resolve();
      watchWait.current = { ids: new Set(ids), queued: false };
      return update(ids);
   }, [update]);
   const later = useCallback(
      (ids: string[]) =>
         run("Could not dismiss Agent updates", () => client.dismissAgentUpdates(ids)),
      [client, run],
   );
   const skip = useCallback(
      (agentId: string, version: string, on = true) =>
         run("Could not skip the version", () => client.skipAgentVersion(agentId, version, on)),
      [client, run],
   );
   const checkNow = useCallback(
      () => run("Could not check for Agent updates", () => client.checkAgentUpdates()),
      [client, run],
   );
   const setPrefs = useCallback(
      (p: UpdatePrefs) =>
         run("Could not save the update settings", () =>
            client.setAgentUpdatePrefs({ ...prefsOf(live.current.updates?.prefs), ...p }),
         ),
      [client, run],
   );

   // The snapshot, then every change. An event that comes before the snapshot wins over it.
   useEffect(() => {
      let stop = false;
      let seen = false;
      let unsub: (() => void) | undefined;
      client
         .subscribeApp((e) => {
            if (e.type !== "AgentUpdatesChanged") return;
            seen = true;
            setUpdates(e.updates);
            const fresh = freshUpdates(e.updates);
            if (!e.announce || !toasts(e.announce) || !fresh.length) return;
            announce({
               key: FOUND,
               title: `Agent updates · ${fresh.length}`,
               text: updateNames(fresh),
               sticky: true,
               actions: [
                  { label: "Update all", run: () => void updateAll() },
                  { label: "Review", run: () => live.current.onReview() },
                  { label: "Later", run: () => void later(fresh.map((x) => x.agent_id)) },
               ],
            });
         })
         .then((u) => (stop ? u() : (unsub = u)))
         .catch(() => {}); // useSessions reports a failed subscription
      client.getAgentUpdates().then(
         (u) => !stop && !seen && setUpdates(u),
         (e) => console.warn("Could not load Agent updates", e),
      );
      return () => {
         stop = true;
         unsub?.();
      };
   }, [client, announce, updateAll, later]);

   /** Running Sessions of an Agent that keep an older version or settings until restarted. */
   const staleSessions = useCallback(
      async (agentId: string) => (await client.listAgentProcesses(agentId)).filter((p) => p.stale),
      [client],
   );
   /** Restarts the idle Agent processes of these Sessions; working ones are skipped. */
   const restartSessions = useCallback(
      (ids: string[]) => client.restartAgentProcesses(ids),
      [client],
   );

   const counted = useMemo(() => countedUpdates(updates), [updates]);
   const fresh = useMemo(() => freshUpdates(updates).length, [updates]);

   // Toasts go away once nothing is left to act on.
   useEffect(() => {
      if (!fresh) withdraw(FOUND);
   }, [fresh, withdraw]);
   useEffect(() => {
      const waiting = waitingUpdates(updates);
      if (!waiting.length) withdraw(WAITING);
      const watched = watchWait.current;
      if (!watched) return;
      const mine = waiting.filter((x) => watched.ids.has(x.agent_id));
      if (mine.length) {
         watchWait.current = null;
         const sessions = mine.reduce(
            (n, x) => n + (x.state.type === "waiting" ? x.state.sessions : 0),
            0,
         );
         announce({
            key: WAITING,
            title: "Update waits for working sessions",
            text: `${mine.map((x) => x.name).join(", ")}: ${sessions} ${sessions === 1 ? "session is" : "sessions are"} working. It installs when they stop.`,
            sticky: true,
            actions: [
               {
                  label: "Install now",
                  run: () =>
                     void update(
                        mine.map((x) => x.agent_id),
                        true,
                     ),
               },
            ],
         });
         return;
      }
      // Every job of that "Update all" was queued and left the queue without waiting.
      const busy = countedUpdates(updates).some(
         (x) =>
            watched.ids.has(x.agent_id) &&
            x.state.type !== "available" &&
            x.state.type !== "failed",
      );
      if (busy) watched.queued = true;
      else if (watched.queued) watchWait.current = null;
   }, [updates, announce, withdraw, update]);

   return {
      updates,
      /** Counted updates (banner, nav badge). */
      counted,
      count: counted.length,
      /** Updates nobody acted on yet (gear dot, toast). */
      fresh,
      prefs: prefsOf(updates?.prefs),
      /** The listed update of an Agent, if any. */
      of: (agentId: string) => updates?.updates.find((x) => x.agent_id === agentId),
      checkNow,
      updateAll,
      /** Queues these updates; `now` installs without waiting for working Sessions. */
      update,
      later,
      skip,
      setPrefs,
      staleSessions,
      restartSessions,
   };
}

export type AgentUpdatesApi = ReturnType<typeof useAgentUpdates>;
