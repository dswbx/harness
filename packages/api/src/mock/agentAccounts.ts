import { CommandError } from "../errors";
import type {
   AccountAuth,
   AccountHome,
   AccountIdentity,
   AccountInfo,
   AccountRule,
   AgentAccount,
   AgentAccountsInfo,
} from "../generated";
import type { MockTransport } from "./mock";

/** Made-up config folder vars, shaped like the core's `agent_quirks::home_env`. */
const MOCK_HOMES: Record<string, { env: string; home: string }> = {
   "claude-acp": { env: "EXAMPLE_CONFIG_DIR", home: "~/.example-agent" },
   "codex-acp": { env: "EXAMPLE_AGENT_HOME", home: "~/.example-codex" },
};
const HOME = "/Users/me";
const IMPLICIT: Stored = { id: "default", name: "Default", home: { type: "inherit" } };

type Stored = { id: string; name: string; home: AccountHome };
type AgentState = { accounts: Stored[]; default: string | null; rules: AccountRule[] };

/** Agent Accounts of the mock (the core keeps them in `agent-settings.json` and `agent-state.json`). */
export type MockAccounts = {
   agents: Map<string, AgentState>;
   /** `<agent>/<account>` -> sign-in as last seen. */
   auth: Map<string, { state: AccountAuth; at_ms: number }>;
   /** `<agent>/<account>` -> who it is signed in as (the core reads the Agent's own files). */
   identity: Map<string, AccountIdentity>;
};

export const mockAccounts = (): MockAccounts => ({
   agents: new Map(),
   auth: new Map(),
   identity: new Map(),
});

const expand = (p: string) => (p === "~" || p.startsWith("~/") ? HOME + p.slice(1) : p);

/** A Folder Rule's glob as a RegExp: `**` any depth, `*` and `?` within one name; `dir/**` also matches `dir`. */
export function ruleMatches(glob: string, folder: string): boolean {
   const g = expand(glob.trim()).replace(/\/+$/, "");
   let re = "";
   for (let i = 0; i < g.length; i++) {
      const c = g[i];
      if (c === "*" && g[i + 1] === "*") {
         re += ".*";
         i++;
      } else if (c === "*") re += "[^/]*";
      else if (c === "?") re += "[^/]";
      else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
   }
   const f = expand(folder).replace(/\/+$/, "");
   if (new RegExp(`^${re}$`).test(f)) return true;
   return g.endsWith("/**") && new RegExp(`^${re}$`).test(`${f}/_`);
}

function stateOf(mock: MockTransport, agentId: string): AgentState {
   return mock.accounts.agents.get(agentId) ?? { accounts: [], default: null, rules: [] };
}

const listOf = (s: AgentState): [Stored, ...Stored[]] =>
   s.accounts.length ? (s.accounts as [Stored, ...Stored[]]) : [IMPLICIT];
const defaultOf = (s: AgentState) => {
   const list = listOf(s);
   return list.find((a) => a.id === s.default)?.id ?? list[0].id;
};

function agentOf(mock: MockTransport, agentId: string) {
   const a = mock.installed.find((x) => x.id === agentId);
   if (!a) throw new CommandError("not_found", `no Agent ${agentId}`);
   return a;
}

const homeOf = (agentId: string) => MOCK_HOMES[agentId];

export function accountsSnapshot(mock: MockTransport): AgentAccountsInfo[] {
   return mock.installed.map((agent) => {
      const s = stateOf(mock, agent.id);
      const def = defaultOf(s);
      const h = homeOf(agent.id);
      const env = mock.agentSettings.env.get(agent.id) ?? [];
      return {
         agent_id: agent.id,
         home_env: h?.env ?? null,
         default_home: h?.home ?? null,
         rules: [...s.rules],
         accounts: listOf(s).map((a): AccountInfo => {
            const seen = mock.accounts.auth.get(`${agent.id}/${a.id}`);
            return {
               id: a.id,
               name: a.name,
               home: a.home,
               home_path:
                  a.home.type === "inherit"
                     ? (h?.home ?? null)
                     : a.home.type === "managed"
                       ? `${HOME}/.harness/agent-homes/${agent.id}/${a.id}`
                       : a.home.type === "folder"
                         ? a.home.path
                         : null,
               is_default: a.id === def,
               implicit: s.accounts.length === 0,
               auth: seen?.state ?? "unknown",
               auth_ms: seen?.at_ms ?? null,
               sessions: mock.sessions.filter(
                  (x) => !x.archived && x.agent_id === agent.id && x.account_id === a.id,
               ).length,
               env_rows: env.filter((r) => r.account === a.id).length,
               identity: mock.accounts.identity.get(`${agent.id}/${a.id}`) ?? null,
            };
         }),
      };
   });
}

function edit(mock: MockTransport, agentId: string, f: (s: AgentState) => void) {
   const s = stateOf(mock, agentId);
   const next: AgentState = { accounts: [...s.accounts], default: s.default, rules: [...s.rules] };
   f(next);
   mock.accounts.agents.set(agentId, next);
   mock.emitApp({ type: "AgentsChanged" });
}

const slug = (name: string) =>
   name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 24) || "account";

export function saveAccount(mock: MockTransport, agentId: string, account: AgentAccount) {
   agentOf(mock, agentId);
   const name = account.name.trim();
   if (!name) throw new CommandError("invalid", "an account needs a name");
   const h = homeOf(agentId);
   let home: AccountHome = account.home ?? { type: "inherit" };
   if (home.type === "folder") {
      const path = home.path.trim().replace(/\/+$/, "");
      if (!path) throw new CommandError("invalid", "pick a folder for the account");
      home = h && expand(path) === expand(h.home) ? { type: "inherit" } : { type: "folder", path };
   }
   if (home.type !== "inherit" && !h)
      throw new CommandError(
         "invalid",
         "This Agent has no known config folder: its accounts can only set env vars",
      );
   const list = listOf(stateOf(mock, agentId));
   let id = account.id ?? "";
   if (!id) {
      const base = slug(name);
      id = base;
      for (let n = 2; id === "default" || list.some((a) => a.id === id); n++) id = `${base}-${n}`;
   } else if (!list.some((a) => a.id === id))
      throw new CommandError("not_found", `no account ${id}`);
   edit(mock, agentId, (s) => {
      if (!s.accounts.length) s.accounts.push(IMPLICIT);
      const i = s.accounts.findIndex((a) => a.id === id);
      const next = { id, name, home };
      if (i >= 0) s.accounts[i] = next;
      else s.accounts.push(next);
   });
}

export function removeAccount(mock: MockTransport, agentId: string, accountId: string) {
   const s = stateOf(mock, agentId);
   const list = listOf(s);
   if (!list.some((a) => a.id === accountId))
      throw new CommandError("not_found", `no account ${accountId}`);
   const used = mock.sessions.filter(
      (x) => !x.archived && x.agent_id === agentId && x.account_id === accountId,
   ).length;
   if (used)
      throw new CommandError(
         "conflict",
         `${used} Session(s) use this account; archive or delete them first`,
      );
   if (list.length === 1) throw new CommandError("invalid", "an Agent keeps at least one account");
   const env = mock.agentSettings.env.get(agentId);
   if (env)
      mock.agentSettings.env.set(
         agentId,
         env.filter((r) => r.account !== accountId),
      );
   edit(mock, agentId, (n) => {
      if (!n.accounts.length) n.accounts = [...list];
      n.accounts = n.accounts.filter((a) => a.id !== accountId);
      n.rules = n.rules.filter((r) => r.account_id !== accountId);
      if (n.default === accountId) n.default = null;
   });
}

export function setDefaultAccount(mock: MockTransport, agentId: string, accountId: string) {
   if (!listOf(stateOf(mock, agentId)).some((a) => a.id === accountId))
      throw new CommandError("not_found", `no account ${accountId}`);
   edit(mock, agentId, (s) => {
      s.default = accountId;
   });
}

export function setRules(mock: MockTransport, agentId: string, rules: AccountRule[]) {
   const list = listOf(stateOf(mock, agentId));
   for (const r of rules) {
      if (!r.glob.trim()) throw new CommandError("invalid", "a folder rule needs a pattern");
      if (/\[[^\]]*$/.test(r.glob)) throw new CommandError("invalid", `${r.glob}: unclosed [`);
      if (!list.some((a) => a.id === r.account_id))
         throw new CommandError("not_found", `no account ${r.account_id}`);
   }
   edit(mock, agentId, (s) => {
      s.rules = rules.map((r) => ({ glob: r.glob.trim(), account_id: r.account_id }));
   });
}

/** The first matching Folder Rule's account, else the default. */
export function resolveAccount(mock: MockTransport, agentId: string, folder?: string | null) {
   const s = stateOf(mock, agentId);
   const list = listOf(s);
   const hit =
      folder?.trim() &&
      s.rules.find((r) => list.some((a) => a.id === r.account_id) && ruleMatches(r.glob, folder));
   return hit ? hit.account_id : defaultOf(s);
}

/** Errors unless `agentId` has `accountId`. */
export function checkAccount(mock: MockTransport, agentId: string, accountId: string) {
   if (!listOf(stateOf(mock, agentId)).some((a) => a.id === accountId))
      throw new CommandError("not_found", `no account ${accountId}`);
}

/** Demo: two accounts of the first Agent (one signed in, one needing sign-in) and a Folder Rule. */
export function seedAccounts(mock: MockTransport) {
   const now = Date.now();
   mock.accounts.agents.set("claude-acp", {
      accounts: [
         { id: "work", name: "Work", home: { type: "managed" } },
         { id: "personal", name: "Personal", home: { type: "inherit" } },
      ],
      default: "personal",
      rules: [{ glob: "~/work/**", account_id: "work" }],
   });
   mock.accounts.auth.set("claude-acp/work", { state: "ready", at_ms: now - 3 * 3600_000 });
   mock.accounts.auth.set("claude-acp/personal", { state: "needs_sign_in", at_ms: now - 600_000 });
   mock.accounts.identity.set("claude-acp/work", { email: "work@example.com", org: "Acme" });
   mock.accounts.identity.set("claude-acp/personal", { email: "me@example.com" });
}
