import type {
   AgentInfo,
   AgentUpdate,
   AgentUpdateState,
   AgentUpdates,
   InstallInfo,
   UpdateNotify,
   UpdatePrefs,
} from "../generated";
import type { MockTransport } from "./mock";

/** The mock's Agent update state (the core keeps it in `agent_updates.rs`). */
export type MockUpdates = {
   prefs: Required<UpdatePrefs>;
   checked_ms: number | null;
   checking: boolean;
   error: string | null;
   /** "Later" per Agent id: the latest version it was given for. */
   later: Map<string, string>;
   skipped: Record<string, string[]>;
   /** Job states by Agent id; none is `available`. */
   states: Map<string, AgentUpdateState>;
   /** For `updated`: the version updated from. */
   from: Map<string, string>;
   /** Working Sessions per Agent id: an update without `now` waits for them. */
   busy: Map<string, number>;
   /** `<agent>@<version>` already announced, so a check announces each update once. */
   announced: Set<string>;
   /** One job at a time. */
   queue: Promise<void>;
};

export const mockUpdates = (): MockUpdates => ({
   prefs: { check_every: "every_6h", notify: "badge_toast", auto_install: "off" },
   checked_ms: null,
   checking: false,
   error: null,
   later: new Map(),
   skipped: {},
   states: new Map(),
   from: new Map(),
   busy: new Map(),
   announced: new Set(),
   queue: Promise.resolve(),
});

/** Dotted numeric compare: `a` is newer than `b`. Unparsable parts count as different (newer). */
function newer(a: string, b: string): boolean {
   const pa = a.split(".").map(Number);
   const pb = b.split(".").map(Number);
   if ([...pa, ...pb].some(Number.isNaN)) return a !== b;
   for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const d = (pa[i] ?? 0) - (pb[i] ?? 0);
      if (d) return d > 0;
   }
   return false;
}

const minor = (v: string) => v.split(".").slice(0, 2).join(".");

/** What `GetAgentUpdates` answers: one entry per installed registry Agent with a newer version (or just updated). */
export function updatesSnapshot(mock: MockTransport): AgentUpdates {
   const u = mock.updates;
   const updates: AgentUpdate[] = [];
   for (const a of mock.installed) {
      if (a.source?.type !== "registry" || !a.version) continue;
      const reg = mock.registry.find(
         (r) => r.id === (a.source as { registry_id: string }).registry_id,
      );
      if (!reg?.install_method) continue;
      const state = u.states.get(a.id);
      const updated = state?.type === "updated";
      if (!updated && !newer(reg.version, a.version)) continue;
      const current = updated ? (u.from.get(a.id) ?? a.version) : a.version;
      const latest = updated ? a.version : reg.version;
      updates.push({
         agent_id: a.id,
         name: a.name,
         icon: a.icon,
         website: reg.website,
         current,
         latest,
         patch: minor(current) === minor(latest),
         held: !!a.install?.held,
         skipped: !!u.skipped[a.id]?.includes(latest),
         later: u.later.get(a.id) === latest,
         state: state ?? { type: "available" },
      });
   }
   return {
      prefs: { ...u.prefs },
      checked_ms: u.checked_ms,
      checking: u.checking,
      error: u.error,
      updates,
      skipped: structuredClone(u.skipped),
   };
}

/** Emits `AgentUpdatesChanged` with the current snapshot. */
export function emitUpdates(mock: MockTransport, announce: UpdateNotify | null = null) {
   mock.emitApp({ type: "AgentUpdatesChanged", updates: updatesSnapshot(mock), announce });
}

/** Updates that a finished check announces: listed, not held, skipped or "later", and not announced before. */
export function announceNew(mock: MockTransport): UpdateNotify | null {
   const fresh = updatesSnapshot(mock).updates.filter(
      (x) => x.state.type === "available" && !x.held && !x.skipped && !x.later,
   );
   const keys = fresh.map((x) => `${x.agent_id}@${x.latest}`);
   const found = keys.filter((k) => !mock.updates.announced.has(k));
   for (const k of found) mock.updates.announced.add(k);
   return found.length ? mock.updates.prefs.notify : null;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * One update with fake timings: downloading 0 → 100 over 2 s, then the check, then `updated`, which
 * switches the installed version (and emits `AgentsChanged`).
 */
export async function runUpdate(mock: MockTransport, agentId: string): Promise<AgentInfo | null> {
   const u = mock.updates;
   const set = (s: AgentUpdateState) => {
      u.states.set(agentId, s);
      emitUpdates(mock);
   };
   const cur = mock.installed.find((a) => a.id === agentId);
   const reg = cur && mock.registry.find((r) => r.id === agentId);
   if (!cur?.version || !reg) return null;
   for (let p = 0; p <= 100; p += 20) {
      set({ type: "downloading", percent: p });
      if (p < 100) await wait(400);
   }
   set({ type: "checking" });
   await wait(800);
   const agent: AgentInfo = {
      ...cur,
      version: reg.version,
      args: cur.command === "npx" ? [`${agentId}@${reg.version}`] : cur.args,
      install: {
         ...cur.install,
         previous: { version: cur.version, command: cur.command, args: cur.args, env: cur.env },
         check: {
            version: reg.version,
            passed: true,
            auth_required: false,
            error: null,
            at_ms: Date.now(),
         },
      } as InstallInfo,
   };
   mock.installed = mock.installed.map((a) => (a.id === agentId ? agent : a));
   mock.installedVersions.set(agentId, reg.version);
   u.from.set(agentId, cur.version);
   set({ type: "updated" });
   mock.emitApp({ type: "AgentsChanged" });
   return agent;
}

/** Queues an update behind the running one; it shows as `waiting` with no Sessions ("Queued") until it starts. */
export function queueUpdate(mock: MockTransport, agentId: string) {
   const u = mock.updates;
   u.states.set(agentId, { type: "waiting", sessions: 0 });
   u.queue = u.queue.then(() => runUpdate(mock, agentId).then(() => {}));
}
