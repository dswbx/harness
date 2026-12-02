import { describe, expect, it } from "vitest";
import { HarnessClient } from "../client/client";
import { ruleMatches } from "./agentAccounts";
import { MockTransport } from "./mock";

function demo() {
   const mock = new MockTransport([], [{ id: "chat", name: "Chat", version: "1" }]);
   mock.seedAgents("demo");
   return { mock, client: new HarnessClient(mock) };
}

describe("mock Agent Accounts", () => {
   it("the demo seed has two accounts, a rule, and the implicit one elsewhere", async () => {
      const { client } = demo();
      const all = await client.listAgentAccounts();
      const first = all.find((a) => a.agent_id === "claude-acp")!;
      expect(first.accounts.map((a) => [a.id, a.auth, a.is_default])).toEqual([
         ["work", "ready", false],
         ["personal", "needs_sign_in", true],
      ]);
      expect(first.rules).toEqual([{ glob: "~/work/**", account_id: "work" }]);
      const other = all.find((a) => a.agent_id === "codex-acp")!;
      expect(other.accounts.map((a) => [a.id, a.implicit])).toEqual([["default", true]]);
   });

   it("resolves rules on the folder, and a new Session gets its account", async () => {
      const { client } = demo();
      expect(await client.resolveAgentAccount("claude-acp", "/Users/me/work/app")).toBe("work");
      expect(await client.resolveAgentAccount("claude-acp", "~/work")).toBe("work");
      expect(await client.resolveAgentAccount("claude-acp", "/Users/me/other")).toBe("personal");
      const id = await client.createSession({
         folder: "/Users/me/work/app",
         agentId: "claude-acp",
         frontendId: "chat",
      });
      const s = (await client.listSessions()).find((x) => x.id === id);
      expect(s?.account_id).toBe("work");
      await expect(client.removeAgentAccount("claude-acp", "work")).rejects.toThrow(/1 Session/);
   });

   it("a Session with an unknown account is refused before it exists", async () => {
      const { client } = demo();
      const before = (await client.listSessions()).length;
      await expect(
         client.createSession({
            folder: "/Users/me/app",
            agentId: "claude-acp",
            frontendId: "chat",
            accountId: "nope",
         }),
      ).rejects.toThrow(/no account nope/);
      await expect(
         client.createQuickSession({
            agentId: "claude-acp",
            frontendId: "chat",
            accountId: "nope",
         }),
      ).rejects.toThrow(/no account nope/);
      expect((await client.listSessions()).length).toBe(before);
   });

   it("adding the first account keeps the implicit one; the own folder is stored as inherit", async () => {
      const { client } = demo();
      const all = await client.saveAgentAccount("codex-acp", {
         id: "",
         name: "Side",
         home: { type: "folder", path: "~/.example-codex/" },
      });
      const accounts = all.find((a) => a.agent_id === "codex-acp")!.accounts;
      expect(accounts.map((a) => [a.id, a.home.type, a.implicit])).toEqual([
         ["default", "inherit", false],
         ["side", "inherit", false],
      ]);
   });

   it("matches globs like the core", () => {
      expect(ruleMatches("~/work/**", "/Users/me/work")).toBe(true);
      expect(ruleMatches("~/work/*", "/Users/me/work/a/b")).toBe(false);
      expect(ruleMatches("/x/*/y", "/x/a/y")).toBe(true);
   });
});
