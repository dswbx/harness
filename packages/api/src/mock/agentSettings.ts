import { CommandError } from "../errors";
import type {
   AgentOptionDef,
   AgentProcessInfo,
   AgentSettingsInfo,
   EnvVar,
   EnvVarView,
} from "../generated";
import { checkAccount } from "./agentAccounts";
import type { MockTransport } from "./mock";

/** A made-up option catalog, shaped like the core's `agent-options.json`. */
export const MOCK_CATALOG: Record<string, AgentOptionDef[]> = {
   "claude-acp": [
      {
         id: "agent_teams",
         label: "Agent teams",
         description: "Let one session start helper agents. May change or break.",
         group: "Experimental",
         env: "EXAMPLE_AGENT_TEAMS",
         kind: { type: "switch", on: "1" },
      },
      {
         id: "max_output_tokens",
         label: "Max output tokens",
         description: "Upper limit for one reply.",
         group: "Model and limits",
         env: "EXAMPLE_MAX_OUTPUT_TOKENS",
         kind: { type: "number", unit: "tokens" },
      },
      {
         id: "shell_timeout",
         label: "Shell command timeout",
         description: "Stop a shell command after this time.",
         group: "Model and limits",
         env: "EXAMPLE_SHELL_TIMEOUT_MS",
         kind: { type: "number", unit: "ms" },
      },
      {
         id: "compact_percent",
         label: "Auto-compact at",
         description: "Summarize the conversation when the context is this full.",
         group: "Context",
         env: "EXAMPLE_COMPACT_PCT",
         kind: { type: "number", unit: "%", min: 1, max: 100 },
      },
      {
         id: "helper_model",
         label: "Helper model",
         description: "Model for helper agents. Default: the session's model.",
         group: "Model and limits",
         env: "EXAMPLE_HELPER_MODEL",
         kind: {
            type: "select",
            options: [
               { value: "small", label: "Small" },
               { value: "large", label: "Large" },
            ],
         },
      },
      {
         id: "web_lookup",
         label: "Web lookup",
         description: "Let the agent look things up on the web.",
         group: "Tools",
         env: "EXAMPLE_CONFIG",
         key: "web.lookup",
         kind: { type: "switch", on: "true" },
      },
      {
         id: "no_telemetry",
         label: "Turn off telemetry",
         group: "Privacy",
         env: "EXAMPLE_DISABLE_TELEMETRY",
         kind: { type: "switch", on: "1" },
      },
   ],
};

/** Env the mock "Harness" sets for every Agent (the core's quirk env). */
export const MOCK_HARNESS_ENV: Record<string, string> = { EXAMPLE_TODO_TOOLS: "1" };

/** A running Agent process of the mock: `rev` is the settings revision it started with. */
export type MockProcess = Omit<AgentProcessInfo, "stale"> & { rev: number };

/** Per-Agent settings of the mock (the core keeps them in `agent-settings.json` and the Keychain). */
export type MockAgentSettings = {
   options: Map<string, Record<string, string>>;
   env: Map<string, EnvVar[]>;
   /** `<agent>/<account or *>/<NAME>` -> value. */
   secrets: Map<string, string>;
   /** Bumps on every save, per Agent: a process started with an older one is stale. */
   rev: Map<string, number>;
   processes: MockProcess[];
};

export const mockAgentSettings = (): MockAgentSettings => ({
   options: new Map(),
   env: new Map(),
   secrets: new Map(),
   rev: new Map(),
   processes: [],
});

const secretKey = (agent: string, r: { account?: string | null; name: string }) =>
   `${agent}/${r.account ?? "*"}/${r.name}`;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function agentOf(mock: MockTransport, agentId: string) {
   const a = mock.installed.find((x) => x.id === agentId);
   if (!a) throw new CommandError("not_found", `no Agent ${agentId}`);
   return a;
}

const catalogOf = (mock: MockTransport, agentId: string) => {
   const a = agentOf(mock, agentId);
   return a.source?.type === "registry" ? (MOCK_CATALOG[a.source.registry_id] ?? []) : [];
};

export function mockProcesses(mock: MockTransport, agentId?: string | null): AgentProcessInfo[] {
   const s = mock.agentSettings;
   return s.processes
      .filter((p) => !agentId || p.agent_id === agentId)
      .map(({ rev, ...p }) => {
         const current = mock.installed.find((a) => a.id === p.agent_id)?.version ?? null;
         return { ...p, stale: rev !== (s.rev.get(p.agent_id) ?? 0) || p.version !== current };
      });
}

export function settingsSnapshot(mock: MockTransport, agentId: string): AgentSettingsInfo {
   const a = agentOf(mock, agentId);
   const s = mock.agentSettings;
   const env: EnvVarView[] = (s.env.get(agentId) ?? []).map((r) => ({
      name: r.name,
      value: r.secret ? "" : (r.value ?? ""),
      secret: !!r.secret,
      has_value: !r.secret || s.secrets.has(secretKey(agentId, r)),
      account: r.account ?? null,
   }));
   return {
      agent_id: agentId,
      catalog: catalogOf(mock, agentId),
      options: { ...(s.options.get(agentId) ?? {}) },
      env,
      spec_env: { ...(a.env ?? {}) },
      harness_env: { ...MOCK_HARNESS_ENV },
      processes: mockProcesses(mock, agentId),
   };
}

function saved(mock: MockTransport, agentId: string) {
   const s = mock.agentSettings;
   s.rev.set(agentId, (s.rev.get(agentId) ?? 0) + 1);
   mock.emitApp({ type: "AgentsChanged" });
}

function numberOk(v: string, min?: number | null, max?: number | null): boolean {
   if (!/^\d+$/.test(v)) return false;
   const n = Number(v);
   return (min == null || n >= min) && (max == null || n <= max);
}

export function setOptions(
   mock: MockTransport,
   agentId: string,
   values: Partial<Record<string, string | null>>,
) {
   const catalog = catalogOf(mock, agentId);
   const cur = { ...(mock.agentSettings.options.get(agentId) ?? {}) };
   for (const [id, v] of Object.entries(values)) {
      const def = catalog.find((d) => d.id === id);
      if (!def) throw new CommandError("invalid", `no setting ${id}`);
      if (v === null || v === undefined) delete cur[id];
      else if (def.kind.type === "switch" && v !== def.kind.on)
         throw new CommandError("invalid", `${def.label}: ${v} is not a valid value`);
      else if (def.kind.type === "number" && !numberOk(v, def.kind.min, def.kind.max))
         throw new CommandError("invalid", `${def.label}: ${v} is not a valid value`);
      else if (def.kind.type === "select" && !def.kind.options.some((c) => c.value === v))
         throw new CommandError("invalid", `${def.label}: ${v} is not a valid value`);
      else cur[id] = v;
   }
   mock.agentSettings.options.set(agentId, cur);
   saved(mock, agentId);
}

export function setEnv(
   mock: MockTransport,
   agentId: string,
   env: EnvVar[],
   secrets: Partial<Record<string, string>>,
) {
   agentOf(mock, agentId);
   const seen = new Set<string>();
   for (const r of env) {
      if (!NAME.test(r.name)) throw new CommandError("invalid", `"${r.name}" is not a valid name`);
      if (r.name === "PATH") throw new CommandError("invalid", "PATH cannot be set");
      const k = `${r.account ?? "*"}/${r.name}`;
      if (r.account) checkAccount(mock, agentId, r.account);
      if (seen.has(k)) throw new CommandError("invalid", `${r.name} is set twice`);
      seen.add(k);
   }
   const secretRows = new Set(
      env.filter((r) => r.secret).map((r) => `${r.account ?? "*"}/${r.name}`),
   );
   const stray = Object.keys(secrets).find((k) => !secretRows.has(k));
   if (stray) throw new CommandError("invalid", `${stray} is not a secret row`);
   const s = mock.agentSettings;
   for (const r of env)
      if (r.secret) {
         const v = secrets[`${r.account ?? "*"}/${r.name}`];
         if (v) s.secrets.set(secretKey(agentId, r), v);
      }
   for (const old of s.env.get(agentId) ?? [])
      if (
         old.secret &&
         !env.some((r) => r.secret && secretKey(agentId, r) === secretKey(agentId, old))
      )
         s.secrets.delete(secretKey(agentId, old));
   s.env.set(
      agentId,
      env.map((r) => ({ ...r, value: r.secret ? "" : (r.value ?? "") })),
   );
   saved(mock, agentId);
}

/** Idle processes start again with the current settings and version; working ones are skipped. */
export function restartProcesses(mock: MockTransport, ids: string[]) {
   const s = mock.agentSettings;
   const restarted: string[] = [];
   const skipped: string[] = [];
   for (const p of s.processes) {
      if (!ids.includes(p.session_id)) continue;
      if (p.working) {
         skipped.push(p.session_id);
         continue;
      }
      p.rev = s.rev.get(p.agent_id) ?? 0;
      p.version = mock.installed.find((a) => a.id === p.agent_id)?.version ?? null;
      restarted.push(p.session_id);
   }
   if (restarted.length) mock.emitApp({ type: "AgentsChanged" });
   return { restarted, skipped };
}

/**
 * `?agents=demo`: Claude has a proxy row and a secret token, and two running Sessions that started
 * before the last change (one idle, one working). `?agents=updating`: the same two Sessions run
 * Claude's current version, so they keep it once its update is done.
 */
export function seedAgentSettings(mock: MockTransport, kind: "demo" | "updating" | "failed") {
   const s = mock.agentSettings;
   const title = (id: string, fallback: string) =>
      mock.sessions.find((x) => x.id === id)?.title ?? fallback;
   if (kind === "demo") {
      s.options.set("claude-acp", { no_telemetry: "1" });
      s.env.set("claude-acp", [
         {
            name: "HTTPS_PROXY",
            value: "http://proxy.example.test:3128",
            secret: false,
            account: null,
         },
         { name: "EXAMPLE_API_TOKEN", value: "", secret: true, account: null },
      ]);
      s.secrets.set("claude-acp/*/EXAMPLE_API_TOKEN", "demo-token");
   }
   if (kind === "failed") return;
   const version = mock.installed.find((a) => a.id === "claude-acp")?.version ?? null;
   const run = (session_id: string, fallback: string, working: boolean): MockProcess => ({
      session_id,
      title: title(session_id, fallback),
      agent_id: "claude-acp",
      working,
      version,
      rev: kind === "demo" ? 0 : 1,
   });
   s.rev.set("claude-acp", 1);
   s.processes = [run("mock-s1", "Session one", false), run("mock-s2", "Session two", true)];
}
