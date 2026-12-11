import { expect, it, vi } from "vitest";
import { createSessionApi, HarnessClient } from "../../client/client";
import { MOCK_LINEAR_ISSUES } from "../fixtures/linear";
import { MockTransport } from "../mock";

const setup = () => {
   const t = new MockTransport([], []);
   return { t, c: new HarnessClient(t), s: createSessionApi(t, "mock-s1") };
};

it("starts connected through the keychain with the HAR prefix", async () => {
   const { c } = setup();
   const st = await c.linearStatus();
   expect(st).toMatchObject({
      connected: true,
      source: "keychain",
      workspace: { name: "Harness", url_key: "harness" },
      user: "Sam Rivera",
      settings: { prefixes: ["HAR"], issue_context: true, agent_tools: true },
   });
   expect(st.teams.map((t) => t.key)).toEqual(["HAR", "OPS"]);
});

it("fixtures cover every state type and the linked task issues", () => {
   const types = new Set(MOCK_LINEAR_ISSUES.map((i) => i.state.type));
   for (const t of ["triage", "backlog", "unstarted", "started", "completed", "canceled"])
      expect(types).toContain(t);
   expect(MOCK_LINEAR_ISSUES.some((i) => i.state.name === "In Review")).toBe(true);
   const url = (k: string) => MOCK_LINEAR_ISSUES.find((i) => i.identifier === k)?.url;
   expect(url("HAR-42")).toBe("https://linear.app/harness/issue/HAR-42/release-v2026-12");
   expect(url("HAR-480")).toBe("https://linear.app/harness/issue/HAR-480/worktree-reliability");
});

it("looks up issues in order, missing for unknown keys", async () => {
   const { s } = setup();
   const r = await s.lookupIssues(["HAR-480", "HAR-9999", "har-42"]);
   expect(r.map((e) => e.status)).toEqual(["found", "missing", "found"]);
});

it("searches: empty means open issues assigned to the user, a key is a lookup, else by title", async () => {
   const { s } = setup();
   const mine = await s.searchIssues();
   expect(mine.length).toBeGreaterThan(0);
   expect(mine.every((i) => i.assignee === "Sam Rivera")).toBe(true);
   expect(mine.every((i) => !["completed", "canceled"].includes(i.state.type))).toBe(true);
   expect((await s.searchIssues("OPS-7")).map((i) => i.identifier)).toEqual(["OPS-7"]);
   expect((await s.searchIssues("worktree rel")).map((i) => i.identifier)).toEqual(["HAR-480"]);
   expect(await s.searchIssues("nothing like this")).toEqual([]);
});

it("set key: bad is rejected, else connected; clear disconnects and lookups fail", async () => {
   const { c, s } = setup();
   const changed = vi.fn();
   await s.onLinearChanged(changed);
   await expect(c.linearSetKey("bad")).rejects.toMatchObject({ code: "auth_required" });
   expect(changed).not.toHaveBeenCalled();
   const off = await c.linearClearKey();
   expect(off).toMatchObject({ connected: false, source: null, workspace: null, teams: [] });
   expect(changed).toHaveBeenCalledTimes(1);
   await expect(s.lookupIssues(["HAR-42"])).rejects.toMatchObject({ code: "auth_required" });
   await expect(s.searchIssues()).rejects.toMatchObject({ code: "auth_required" });
   expect((await c.linearSetKey("good")).connected).toBe(true);
   expect(changed).toHaveBeenCalledTimes(2);
   expect((await s.lookupIssues(["HAR-42"]))[0]?.status).toBe("found");
});

it("settings round trip with defaults, and a write emits LinearChanged", async () => {
   const { c, s } = setup();
   const changed = vi.fn();
   await s.onLinearChanged(changed);
   expect(await c.getLinearSettings()).toEqual({
      prefixes: [],
      issue_context: true,
      agent_tools: true,
   });
   await c.setLinearSettings({ prefixes: ["HAR", "OPS"], issue_context: false });
   expect(changed).toHaveBeenCalledTimes(1);
   expect(await c.getLinearSettings()).toEqual({
      prefixes: ["HAR", "OPS"],
      issue_context: false,
      agent_tools: true,
   });
   expect((await c.linearStatus()).settings).toMatchObject({ prefixes: ["HAR", "OPS"] });
});

it("github status returns the mock user", async () => {
   expect(await setup().c.githubStatus()).toBe("dswbx");
});

it("offline: still connected with the error and no workspace, lookups fail as unavailable", async () => {
   const { t, c, s } = setup();
   t.linearOffline = true;
   expect(await c.linearStatus()).toMatchObject({
      connected: true,
      source: "keychain",
      workspace: null,
      error: "Linear: error sending request",
   });
   await expect(s.lookupIssues(["HAR-42"])).rejects.toMatchObject({ code: "unavailable" });
   t.linearOffline = false;
   expect(await c.linearStatus()).toMatchObject({ connected: true, error: null });
});
