import { CommandError } from "../../errors";
import type { AgentInfo, CommandResult, InstallInfo } from "../../generated";
import {
   accountsSnapshot,
   removeAccount,
   resolveAccount,
   saveAccount,
   setDefaultAccount,
   setRules,
} from "../agentAccounts";
import {
   mockProcesses,
   restartProcesses,
   setEnv,
   setOptions,
   settingsSnapshot,
} from "../agentSettings";
import { announceNew, emitUpdates, queueUpdate, runUpdate, updatesSnapshot } from "../agentUpdates";
import type { Handlers } from "./types";

const signIn = async (): Promise<CommandResult> => {
   await new Promise((r) => setTimeout(r, 400));
   return { type: "Ok" };
};

export const agentsHandlers = {
   ListAgents: (mock) => {
      return { type: "Agents", agents: [...mock.installed] };
   },
   ListRegistry: (mock) => {
      return {
         type: "Registry",
         agents: mock.registry.map((a) => ({
            ...a,
            installed_version: mock.installedVersions.get(a.id) ?? null,
         })),
      };
   },
   InstallAgent: async (mock, cmd) => {
      const entry = mock.registry.find((a) => a.id === cmd.registry_id);
      if (!entry)
         throw new CommandError("not_found", `${cmd.registry_id} is not in the ACP Registry`);
      if (!entry.install_method)
         throw new CommandError("agent_unavailable", "Agent is not installable on this machine");
      // An update of an installed Agent runs now and reports its states as the updater's would.
      if (updatesSnapshot(mock).updates.some((u) => u.agent_id === entry.id && !u.held)) {
         const updated = await runUpdate(mock, entry.id);
         if (updated) return { type: "AgentInstalled", agent: updated };
      }
      await new Promise((r) => setTimeout(r, 1500));
      const agent: AgentInfo = {
         id: entry.id,
         name: entry.name,
         command: entry.install_method,
         args: [entry.id],
         env: {},
         source: { type: "registry", registry_id: entry.id },
         version: entry.version,
         icon: entry.icon,
         install: {
            sha256: null,
            unverified: false,
            previous: null,
            held: false,
            check: {
               version: entry.version,
               passed: true,
               auth_required: false,
               error: null,
               at_ms: Date.now(),
            },
         },
      };
      mock.installed = [...mock.installed.filter((a) => a.id !== agent.id), agent];
      mock.installedVersions.set(entry.id, entry.version);
      mock.emitApp({ type: "AgentsChanged" });
      return { type: "AgentInstalled", agent };
   },
   GetAgentUpdates: (mock) => ({ type: "AgentUpdates", updates: updatesSnapshot(mock) }),
   CheckAgentUpdates: async (mock) => {
      const u = mock.updates;
      u.checking = true;
      emitUpdates(mock);
      await new Promise((r) => setTimeout(r, 600));
      // `updated` entries stay listed until the next check.
      for (const [id, s] of u.states)
         if (s.type === "updated") {
            u.states.delete(id);
            u.from.delete(id);
         }
      u.checking = false;
      u.error = null;
      u.checked_ms = Date.now();
      emitUpdates(mock, announceNew(mock));
      return { type: "AgentUpdates", updates: updatesSnapshot(mock) };
   },
   UpdateAgents: (mock, cmd) => {
      const u = mock.updates;
      const listed = updatesSnapshot(mock).updates;
      for (const id of cmd.agent_ids) {
         const x = listed.find((l) => l.agent_id === id);
         if (!x || x.held || x.state.type === "updated") continue;
         const s = x.state;
         // Already queued or running: only "Install now" moves a waiting one on.
         if (s.type === "downloading" || s.type === "checking") continue;
         if (s.type === "waiting" && (s.sessions === 0 || !cmd.now)) continue;
         const busy = u.busy.get(id) ?? 0;
         if (busy > 0 && !cmd.now) u.states.set(id, { type: "waiting", sessions: busy });
         else queueUpdate(mock, id);
      }
      emitUpdates(mock);
      return { type: "AgentUpdates", updates: updatesSnapshot(mock) };
   },
   DismissAgentUpdates: (mock, cmd) => {
      for (const x of updatesSnapshot(mock).updates)
         if (cmd.agent_ids.includes(x.agent_id)) mock.updates.later.set(x.agent_id, x.latest);
      emitUpdates(mock);
      return { type: "AgentUpdates", updates: updatesSnapshot(mock) };
   },
   SkipAgentVersion: (mock, cmd) => {
      const sk = mock.updates.skipped;
      const rest = (sk[cmd.agent_id] ?? []).filter((v) => v !== cmd.version);
      if (cmd.skip) rest.push(cmd.version);
      if (rest.length) sk[cmd.agent_id] = rest;
      else delete sk[cmd.agent_id];
      emitUpdates(mock);
      return { type: "AgentUpdates", updates: updatesSnapshot(mock) };
   },
   SetAgentUpdatePrefs: (mock, cmd) => {
      const set = Object.entries(cmd.prefs).filter(([, v]) => v !== undefined);
      mock.updates.prefs = { ...mock.updates.prefs, ...Object.fromEntries(set) };
      emitUpdates(mock);
      return { type: "AgentUpdates", updates: updatesSnapshot(mock) };
   },
   GetAgentSettings: (mock, cmd) => ({
      type: "AgentSettings",
      settings: settingsSnapshot(mock, cmd.agent_id),
   }),
   SetAgentOptions: (mock, cmd) => {
      setOptions(mock, cmd.agent_id, cmd.values);
      return { type: "AgentSettings", settings: settingsSnapshot(mock, cmd.agent_id) };
   },
   SetAgentEnv: (mock, cmd) => {
      setEnv(mock, cmd.agent_id, cmd.env, cmd.secrets ?? {});
      return { type: "AgentSettings", settings: settingsSnapshot(mock, cmd.agent_id) };
   },
   ListAgentProcesses: (mock, cmd) => ({
      type: "AgentProcesses",
      processes: mockProcesses(mock, cmd.agent_id),
   }),
   RestartAgentProcesses: (mock, cmd) => ({
      type: "AgentsRestarted",
      ...restartProcesses(mock, cmd.session_ids),
   }),
   ListAgentAccounts: (mock) => ({ type: "AgentAccounts", agents: accountsSnapshot(mock) }),
   SaveAgentAccount: (mock, cmd) => {
      saveAccount(mock, cmd.agent_id, cmd.account);
      return { type: "AgentAccounts", agents: accountsSnapshot(mock) };
   },
   RemoveAgentAccount: (mock, cmd) => {
      removeAccount(mock, cmd.agent_id, cmd.account_id);
      return { type: "AgentAccounts", agents: accountsSnapshot(mock) };
   },
   SetDefaultAgentAccount: (mock, cmd) => {
      setDefaultAccount(mock, cmd.agent_id, cmd.account_id);
      return { type: "AgentAccounts", agents: accountsSnapshot(mock) };
   },
   SetAccountRules: (mock, cmd) => {
      setRules(mock, cmd.agent_id, cmd.rules);
      return { type: "AgentAccounts", agents: accountsSnapshot(mock) };
   },
   ResolveAgentAccount: (mock, cmd) => ({
      type: "Account",
      account_id: resolveAccount(mock, cmd.agent_id, cmd.folder),
   }),
   AddCustomAgent: (mock, cmd) => {
      const slug = cmd.name
         .toLowerCase()
         .replace(/[^a-z0-9]+/g, "-")
         .replace(/^-|-$/g, "");
      if (!slug) throw new CommandError("invalid", "name required");
      const agent: AgentInfo = {
         id: `custom-${slug}`,
         name: cmd.name,
         command: cmd.command,
         args: cmd.args ?? [],
         env: cmd.env ?? {},
         source: { type: "custom" },
         version: null,
         icon: null,
         install: {
            sha256: null,
            unverified: false,
            previous: null,
            held: false,
            check: null,
         },
      };
      mock.installed = [...mock.installed.filter((a) => a.id !== agent.id), agent];
      mock.emitApp({ type: "AgentsChanged" });
      return { type: "AgentInstalled", agent };
   },
   HoldAgentVersion: (mock, cmd) => {
      const cur = mock.installed.find((a) => a.id === cmd.agent_id);
      if (!cur) throw new CommandError("not_found", `unknown Agent ${cmd.agent_id}`);
      const agent = { ...cur, install: { ...cur.install, held: cmd.hold } as InstallInfo };
      mock.installed = mock.installed.map((a) => (a.id === agent.id ? agent : a));
      mock.emitApp({ type: "AgentsChanged" });
      return { type: "AgentInstalled", agent };
   },
   RollbackAgent: (mock, cmd) => {
      const cur = mock.installed.find((a) => a.id === cmd.agent_id);
      const prev = cur?.install?.previous;
      if (!cur) throw new CommandError("not_found", `unknown Agent ${cmd.agent_id}`);
      if (!prev) throw new CommandError("conflict", `${cur.name} has no previous version`);
      const agent: AgentInfo = {
         ...cur,
         version: prev.version,
         command: prev.command,
         args: prev.args,
         env: prev.env,
         install: { ...cur.install, previous: null, held: true, check: null } as InstallInfo,
      };
      mock.installed = mock.installed.map((a) => (a.id === agent.id ? agent : a));
      mock.installedVersions.set(agent.id, prev.version);
      mock.emitApp({ type: "AgentsChanged" });
      return { type: "AgentInstalled", agent };
   },
   RemoveAgent: (mock, cmd) => {
      mock.installed = mock.installed.filter((a) => a.id !== cmd.agent_id);
      mock.installedVersions.delete(cmd.agent_id);
      mock.emitApp({ type: "AgentsChanged" });
      return { type: "Ok" };
   },
   Authenticate: signIn,
   OpenAuthTerminal: signIn,
   // A pretend login in a new tab: it signs in after a few seconds, unless its tab was closed.
   AuthInTerminal: (mock, cmd) => {
      const sid = cmd.session_id;
      const tabs = mock.tabs(sid);
      const id = ++tabs.next;
      tabs.ids.push(id);
      mock.emitApp({ type: "TerminalsChanged", session_id: sid });
      setTimeout(() => {
         const open = tabs.ids.includes(id);
         if (open) {
            mock.endTerminal(sid, id, 0);
            mock.emitApp({ type: "TerminalsChanged", session_id: sid });
         }
         mock.emit(
            sid,
            {
               type: "AuthFinished",
               method_id: cmd.method_id,
               method_name: "Codex login",
               outcome: open ? "signed_in" : "cancelled",
               exit_code: open ? 0 : null,
            },
            cmd.thread_id ?? null,
         );
      }, 3000);
      return { type: "TerminalOpened", terminal_id: id };
   },
   ListFrontends: (mock) => {
      return {
         type: "Frontends",
         frontends: mock.frontends.map((f) => ({
            ...f,
            frontend_tools: f.frontend_tools ?? [],
         })),
      };
   },
} satisfies Partial<Handlers>;
