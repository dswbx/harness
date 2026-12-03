import type {
   AccountInfo,
   AgentAccountsInfo,
   AgentInfo,
   FrontendManifest,
   SessionSummary,
} from "@harness/api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
   pickStart,
   quickDefault,
   saveAgent,
   savedAgent,
   savedChoice,
   startQuickSession,
} from "./startSession";

const agent = (id: string) => ({ id, name: id }) as AgentInfo;
const fe = (id: string) => ({ id }) as FrontendManifest;
const sess = (agent_id: string, created_ms: number, account_id: string | null = null) =>
   ({ id: `s${created_ms}`, agent_id, created_ms, account_id }) as SessionSummary;
const acct = (id: string, is_default = false) => ({ id, name: id, is_default }) as AccountInfo;
/** `b` has two accounts (y the default); the others only the implicit one. */
const accounts = [
   { agent_id: "a", accounts: [acct("default", true)] },
   { agent_id: "b", accounts: [acct("x"), acct("y", true)] },
   { agent_id: "c", accounts: [acct("default", true)] },
] as AgentAccountsInfo[];

const agents = [agent("a"), agent("b"), agent("c")];
const frontends = [fe("inspector"), fe("chat")];
const sessions = [sess("b", 1), sess("c", 5), sess("a", 2)];

describe("pickStart", () => {
   it("+ (newest): the newest Session's Agent, the chat Frontend", () => {
      const r = pickStart({ agents, frontends, sessions, fallback: "newest" });
      expect(r.agent?.id).toBe("c");
      expect(r.frontendId).toBe("chat");
   });
   it("newest falls back to the first Agent when that one is gone or there are no Sessions", () => {
      expect(
         pickStart({ agents: [agent("a")], frontends, sessions, fallback: "newest" }).agent?.id,
      ).toBe("a");
      expect(pickStart({ agents, frontends, sessions: [], fallback: "newest" }).agent?.id).toBe(
         "a",
      );
   });
   it("a preferred Agent wins when installed, else the fallback", () => {
      const p = { agents, frontends, sessions, fallback: "newest" as const };
      expect(pickStart({ ...p, preferred: [{ agentId: "b", accountId: null }] }).agent?.id).toBe(
         "b",
      );
      expect(pickStart({ ...p, preferred: [{ agentId: "gone", accountId: null }] }).agent?.id).toBe(
         "c",
      );
   });
   it("Composer: the picked Agent wins, else the newest Session's, else the first", () => {
      const p = { agents, frontends, sessions, fallback: "newest" as const };
      expect(pickStart(p).agent?.id).toBe("c");
      expect(pickStart({ ...p, preferred: [{ agentId: "b", accountId: null }] }).agent?.id).toBe(
         "b",
      );
      expect(pickStart({ ...p, preferred: [{ agentId: "", accountId: null }] }).agent?.id).toBe(
         "c",
      );
      expect(pickStart({ ...p, agents: [agent("a"), agent("b")] }).agent?.id).toBe("a");
      expect(pickStart({ ...p, sessions: [] }).agent?.id).toBe("a");
   });
   it("fallback first ignores the newest Session", () => {
      expect(pickStart({ agents, frontends, sessions, fallback: "first" }).agent?.id).toBe("a");
   });
   it("Frontend: the preferred as is, else chat, else the first", () => {
      const p = { agents, sessions, fallback: "first" as const };
      expect(pickStart({ ...p, frontends, preferredFrontendId: "inspector" }).frontendId).toBe(
         "inspector",
      );
      expect(pickStart({ ...p, frontends: [fe("x"), fe("y")] }).frontendId).toBe("x");
   });
   it("nothing installed: no Agent, no Frontend", () => {
      const r = pickStart({ agents: [], frontends: [], sessions, fallback: "newest" });
      expect(r).toEqual({ agent: undefined, accountId: null, frontendId: undefined });
   });
   it("quick order: explicit pick, then the quick default, then last used, then the newest", () => {
      const p = { agents, frontends, accounts, fallback: "newest" as const };
      const pick = { agentId: "a", accountId: null };
      const fixed = { agentId: "b", accountId: "x" };
      const last = { agentId: "c", accountId: null };
      const at = (preferred: Parameters<typeof pickStart>[0]["preferred"]) => {
         const r = pickStart({ ...p, sessions: [sess("b", 9, "x")], preferred });
         return [r.agent?.id, r.accountId];
      };
      expect(at([pick, fixed, last])).toEqual(["a", "default"]);
      expect(at([undefined, fixed, last])).toEqual(["b", "x"]);
      expect(at([undefined, null, last])).toEqual(["c", "default"]);
      expect(at([undefined, null, null])).toEqual(["b", "x"]);
      // A gone Agent is skipped; a gone account gives the Agent's default.
      expect(
         at([
            { agentId: "gone", accountId: null },
            { agentId: "b", accountId: "gone" },
         ]),
      ).toEqual(["b", "y"]);
   });
   it("the newest Session's account goes with its Agent only; no accounts known: none", () => {
      const p = { agents, frontends, fallback: "newest" as const };
      expect(pickStart({ ...p, accounts, sessions: [sess("b", 1, "x")] }).accountId).toBe("x");
      expect(pickStart({ ...p, accounts, sessions: [sess("gone", 1, "x")] }).accountId).toBe(
         "default",
      );
      expect(pickStart({ ...p, sessions: [sess("b", 1, "x")] }).accountId).toBeNull();
   });
});

describe("quickDefault", () => {
   it("reads a fixed Agent and account; last used, missing or odd values: null", () => {
      expect(quickDefault({ mode: "fixed", agent_id: "b", account_id: "x" })).toEqual({
         agentId: "b",
         accountId: "x",
      });
      expect(quickDefault({ mode: "fixed", agent_id: "b" })).toEqual({
         agentId: "b",
         accountId: null,
      });
      expect(quickDefault({ mode: "last" })).toBeNull();
      expect(quickDefault(null)).toBeNull();
      expect(quickDefault({ mode: "fixed" })).toBeNull();
   });
});

describe("startQuickSession", () => {
   let store: Map<string, string>;
   beforeEach(() => {
      store = new Map();
      vi.stubGlobal("localStorage", {
         getItem: (k: string) => store.get(k) ?? null,
         setItem: (k: string, v: string) => void store.set(k, v),
         removeItem: (k: string) => void store.delete(k),
      });
   });
   const client = (o: { agents?: AgentInfo[]; quick?: unknown } = {}) => {
      const createQuickSession = vi.fn().mockResolvedValue("new");
      const listSessions = vi.fn().mockResolvedValue(sessions);
      return {
         createQuickSession,
         listSessions,
         c: {
            listAgents: async () => o.agents ?? agents,
            listFrontends: async () => frontends,
            listSessions,
            listAgentAccounts: async () => accounts,
            getAppSetting: async () => o.quick ?? null,
            createQuickSession,
         } as never,
      };
   };
   it("creates by the newest-Session policy, using given sessions without fetching", async () => {
      const { c, createQuickSession, listSessions } = client();
      const r = await startQuickSession(c, { sessions: [sess("b", 9)] });
      expect(createQuickSession).toHaveBeenCalledWith({
         agentId: "b",
         frontendId: "chat",
         accountId: "y",
      });
      expect(listSessions).not.toHaveBeenCalled();
      expect(r?.id).toBe("new");
   });
   it("the overlay uses the saved Agent, else the newest Session's", async () => {
      saveAgent("b", "x");
      expect(savedAgent()).toBe("b");
      expect(savedChoice()).toEqual({ agentId: "b", accountId: "x" });
      const one = client();
      await startQuickSession(one.c, { useSavedAgent: true });
      expect(one.createQuickSession).toHaveBeenCalledWith({
         agentId: "b",
         frontendId: "chat",
         accountId: "x",
      });
      store.clear();
      const two = client();
      await startQuickSession(two.c, { useSavedAgent: true });
      expect(two.createQuickSession).toHaveBeenCalledWith({
         agentId: "c",
         frontendId: "chat",
         accountId: "default",
      });
   });
   it("the quick default wins over the saved one; an explicit pick wins over both", async () => {
      saveAgent("a");
      const fixed = { mode: "fixed", agent_id: "b", account_id: "x" };
      const one = client({ quick: fixed });
      await startQuickSession(one.c, { useSavedAgent: true });
      expect(one.createQuickSession).toHaveBeenCalledWith(
         expect.objectContaining({ agentId: "b", accountId: "x" }),
      );
      const two = client({ quick: fixed });
      await startQuickSession(two.c, {
         useSavedAgent: true,
         pick: { agentId: "c", accountId: null },
      });
      expect(two.createQuickSession).toHaveBeenCalledWith(
         expect.objectContaining({ agentId: "c", accountId: "default" }),
      );
   });
   it("null and nothing created without an Agent", async () => {
      const { c, createQuickSession } = client({ agents: [] });
      expect(await startQuickSession(c)).toBeNull();
      expect(createQuickSession).not.toHaveBeenCalled();
   });
});
