import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentUpdates, AppEvent } from "../generated";
import { MockTransport } from "./mock";

afterEach(() => vi.useRealTimers());

const result = async (mock: MockTransport, cmd: Parameters<MockTransport["execute"]>[0]) => {
   const r = await mock.execute(cmd);
   if (r.type !== "AgentUpdates") throw new Error(r.type);
   return r.updates;
};
const stateOf = (u: AgentUpdates, id: string) =>
   u.updates.find((x) => x.agent_id === id)?.state.type;

describe("mock Agent updates", () => {
   it("demo: one available update (Claude 1.1.0 → 1.2.0)", async () => {
      const mock = new MockTransport([], []);
      mock.seedAgents("demo");
      const u = await result(mock, { type: "GetAgentUpdates" });
      expect(u.updates.map((x) => [x.agent_id, x.current, x.latest, x.state.type])).toEqual([
         ["claude-acp", "1.1.0", "1.2.0", "available"],
      ]);
   });

   it("updating: downloading, waiting, two available; a check announces once", async () => {
      vi.useFakeTimers();
      const mock = new MockTransport([], []);
      const events: AppEvent[] = [];
      await mock.subscribeApp((e) => events.push(e));
      mock.seedAgents("updating");
      const u = await result(mock, { type: "GetAgentUpdates" });
      expect(u.updates.map((x) => [x.agent_id, x.state])).toEqual([
         ["claude-acp", { type: "downloading", percent: 40 }],
         ["codex-acp", { type: "waiting", sessions: 2 }],
         ["opencode", { type: "available" }],
         ["kestrel-acp", { type: "available" }],
      ]);
      await vi.advanceTimersByTimeAsync(2000);
      const announced = events.filter((e) => e.type === "AgentUpdatesChanged" && e.announce);
      expect(announced).toHaveLength(1);
   });

   it("failed: the failed update and the skipped version", async () => {
      const mock = new MockTransport([], []);
      mock.seedAgents("failed");
      const u = await result(mock, { type: "GetAgentUpdates" });
      expect(stateOf(u, "claude-acp")).toBe("failed");
      expect(u.updates.find((x) => x.agent_id === "codex-acp")?.skipped).toBe(true);
      expect(u.skipped).toEqual({ "codex-acp": ["0.10.0"] });
   });

   it("UpdateAgents waits for working Sessions unless now, then downloads, checks and switches", async () => {
      vi.useFakeTimers();
      const mock = new MockTransport([], []);
      mock.seedAgents("updating");
      let u = await result(mock, { type: "UpdateAgents", agent_ids: ["codex-acp", "opencode"] });
      expect(stateOf(u, "codex-acp")).toBe("waiting");
      expect(u.updates.find((x) => x.agent_id === "opencode")?.state).toEqual({
         type: "waiting",
         sessions: 0,
      });
      await vi.advanceTimersByTimeAsync(400);
      expect(stateOf(await result(mock, { type: "GetAgentUpdates" }), "opencode")).toBe(
         "downloading",
      );
      await vi.advanceTimersByTimeAsync(3000);
      u = await result(mock, { type: "GetAgentUpdates" });
      const done = u.updates.find((x) => x.agent_id === "opencode");
      expect([done?.state.type, done?.current, done?.latest]).toEqual([
         "updated",
         "0.4.2",
         "0.5.0",
      ]);
      expect(mock.installed.find((a) => a.id === "opencode")?.version).toBe("0.5.0");
      // Still waiting for its Sessions; "Install now" runs it.
      expect(stateOf(u, "codex-acp")).toBe("waiting");
      await result(mock, { type: "UpdateAgents", agent_ids: ["codex-acp"], now: true });
      await vi.advanceTimersByTimeAsync(3500);
      expect(stateOf(await result(mock, { type: "GetAgentUpdates" }), "codex-acp")).toBe("updated");
   });

   it("Later, skip and prefs", async () => {
      const mock = new MockTransport([], []);
      mock.seedAgents("demo");
      let u = await result(mock, { type: "DismissAgentUpdates", agent_ids: ["claude-acp"] });
      expect(u.updates[0]?.later).toBe(true);
      u = await result(mock, {
         type: "SkipAgentVersion",
         agent_id: "claude-acp",
         version: "1.2.0",
         skip: true,
      });
      expect([u.updates[0]?.skipped, u.skipped]).toEqual([true, { "claude-acp": ["1.2.0"] }]);
      u = await result(mock, {
         type: "SkipAgentVersion",
         agent_id: "claude-acp",
         version: "1.2.0",
         skip: false,
      });
      expect(u.skipped).toEqual({});
      u = await result(mock, { type: "SetAgentUpdatePrefs", prefs: { auto_install: "patch" } });
      expect(u.prefs).toEqual({
         check_every: "every_6h",
         notify: "badge_toast",
         auto_install: "patch",
      });
   });
});
