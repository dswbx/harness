import { describe, expect, it } from "vitest";
import { HarnessClient } from "../client/client";
import { MockTransport } from "./mock";

function demo() {
   const mock = new MockTransport([], []);
   mock.seedAgents("demo");
   return { mock, client: new HarnessClient(mock) };
}

describe("mock Agent settings", () => {
   it("the demo seed has a secret row with a value and stale processes", async () => {
      const { client } = demo();
      const s = await client.getAgentSettings("claude-acp");
      expect(s.env.find((r) => r.secret)).toMatchObject({ value: "", has_value: true });
      expect(s.processes.map((p) => [p.session_id, p.stale, p.working])).toEqual([
         ["mock-s1", true, false],
         ["mock-s2", true, true],
      ]);
      expect(s.catalog.length).toBeGreaterThan(0);
   });

   it("a removed secret row leaves the store; a restarted process is current", async () => {
      const { mock, client } = demo();
      await client.setAgentEnv("claude-acp", []);
      expect(mock.agentSettings.secrets.size).toBe(0);
      const r = await client.restartAgentProcesses(["mock-s1", "mock-s2"]);
      expect(r).toEqual({ restarted: ["mock-s1"], skipped: ["mock-s2"] });
      const stale = (await client.listAgentProcesses("claude-acp")).map((p) => p.stale);
      expect(stale).toEqual([false, true]);
      await client.setAgentOptions("claude-acp", { agent_teams: "1" });
      expect((await client.listAgentProcesses()).every((p) => p.stale)).toBe(true);
   });

   it("refuses bad names, PATH and unknown options", async () => {
      const { client } = demo();
      const row = (name: string) => ({ name, value: "x", secret: false, account: null });
      await expect(client.setAgentEnv("claude-acp", [row("1A")])).rejects.toThrow();
      await expect(client.setAgentEnv("claude-acp", [row("PATH")])).rejects.toThrow();
      await expect(client.setAgentOptions("claude-acp", { nope: "1" })).rejects.toThrow();
   });

   it("like the core: refuses a row of an unknown account and a secret for no secret row", async () => {
      const { client } = demo();
      const before = await client.getAgentSettings("claude-acp");
      const row = { name: "A_URL", value: "x", secret: false, account: "nope" };
      await expect(client.setAgentEnv("claude-acp", [row])).rejects.toThrow(/no account nope/);
      const plain = { ...row, account: "work" };
      await expect(
         client.setAgentEnv("claude-acp", [plain], { "work/A_URL": "x" }),
      ).rejects.toThrow(/not a secret row/);
      await expect(
         client.setAgentEnv("claude-acp", [{ ...plain, secret: true }], { "*/A_URL": "x" }),
      ).rejects.toThrow(/not a secret row/);
      expect(await client.getAgentSettings("claude-acp")).toEqual(before);
      await client.setAgentEnv("claude-acp", [{ ...plain, secret: true }], { "work/A_URL": "x" });
      expect((await client.getAgentSettings("claude-acp")).env).toEqual([
         { name: "A_URL", value: "", secret: true, has_value: true, account: "work" },
      ]);
   });
});
