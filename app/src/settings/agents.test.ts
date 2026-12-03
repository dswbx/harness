import type { AgentInfo, RegistryAgent } from "@harness/api";
import { describe, expect, it } from "vitest";
import { parseEnvLines } from "./agents";
import {
   agentStatus,
   checkLine,
   filterInstalled,
   filterRegistry,
   updateFor,
} from "./agents/status";

const agent = (check: unknown): AgentInfo =>
   ({ id: "a", install: check === undefined ? null : { check } }) as unknown as AgentInfo;

describe("checkLine", () => {
   it("nothing without an install or a check", () => {
      expect(checkLine({ id: "a" } as AgentInfo)).toBeNull();
      expect(checkLine(agent(undefined))).toBeNull();
      expect(checkLine(agent(null))).toBeNull();
   });
   it("a passed check", () => {
      expect(checkLine(agent({ passed: true, version: "1.2.3", auth_required: false }))).toEqual({
         ok: true,
         text: "v1.2.3 check passed",
      });
   });
   it("a passed check that needs a sign-in", () => {
      expect(checkLine(agent({ passed: true, version: "1.2.3", auth_required: true }))).toEqual({
         ok: true,
         text: "v1.2.3 check passed (sign-in needed)",
      });
   });
   it("a failed check: only the first line of the error", () => {
      expect(
         checkLine(agent({ passed: false, version: "2.0.0", error: "boom\nstack line\nmore" })),
      ).toEqual({ ok: false, text: "Update to v2.0.0 was refused, check failed: boom" });
   });
   it("a failed check without an error text", () => {
      expect(checkLine(agent({ passed: false, version: "2.0.0" }))).toEqual({
         ok: false,
         text: "Update to v2.0.0 was refused, check failed: ",
      });
   });
});

describe("parseEnvLines", () => {
   it("KEY=VALUE per line", () => {
      expect(parseEnvLines("A=1\nB=two")).toEqual({ A: "1", B: "two" });
   });
   it("empty text and blank lines give nothing", () => {
      expect(parseEnvLines("")).toEqual({});
      expect(parseEnvLines("\n  \n\t\n")).toEqual({});
      expect(parseEnvLines("A=1\n\n\nB=2\n")).toEqual({ A: "1", B: "2" });
   });
   it("the line and the key are trimmed, the value is kept as typed after the first =", () => {
      expect(parseEnvLines("  KEY  = a b \n")).toEqual({ KEY: " a b" });
      expect(parseEnvLines("URL=https://x/?a=b=c")).toEqual({ URL: "https://x/?a=b=c" });
   });
   it("an empty value is allowed", () => {
      expect(parseEnvLines("EMPTY=")).toEqual({ EMPTY: "" });
   });
   it("a later line of the same key wins", () => {
      expect(parseEnvLines("A=1\nA=2")).toEqual({ A: "2" });
   });
   it("handles CRLF line ends (the trim drops the CR)", () => {
      expect(parseEnvLines("A=1\r\nB=2\r\n")).toEqual({ A: "1", B: "2" });
   });
   it("throws for a line without = or without a key", () => {
      expect(() => parseEnvLines("A=1\nnope")).toThrow(
         'Invalid env line "nope", expected KEY=VALUE',
      );
      expect(() => parseEnvLines("=x")).toThrow('Invalid env line "=x"');
   });
});

const installed = (over: Partial<AgentInfo> = {}): AgentInfo => ({
   id: "fake-acp",
   name: "Fake Agent",
   command: "npx",
   args: [],
   source: { type: "registry", registry_id: "fake-acp" },
   version: "1.0.0",
   icon: null,
   ...over,
});
const entry = (over: Partial<RegistryAgent> = {}): RegistryAgent => ({
   id: "fake-acp",
   name: "Fake Agent",
   version: "1.1.0",
   description: "A made-up Agent for tests",
   icon: null,
   website: null,
   install_method: "npx",
   installed_version: "1.0.0",
   ...over,
});
const check = (passed: boolean, version = "1.0.0", auth_required = false) => ({
   install: { check: { version, passed, auth_required, error: passed ? null : "boom", at_ms: 1 } },
});

describe("agentStatus", () => {
   it("no check: not checked", () => {
      expect(agentStatus(installed())).toEqual({ kind: "unchecked", label: "Not checked" });
   });
   it("a passed check of the current version", () => {
      expect(agentStatus(installed(check(true))).kind).toBe("check_passed");
   });
   it("never shows sign-in from the conformance check (throwaway HOME)", () => {
      expect(agentStatus(installed(check(true, "1.0.0", true))).kind).toBe("check_passed");
   });
   it("a failed check of the current version", () => {
      expect(agentStatus(installed(check(false)))).toEqual({
         kind: "check_failed",
         label: "Check failed",
      });
   });
   it("a refused update: the check of another version failed", () => {
      expect(agentStatus(installed(check(false, "2.0.0")))).toEqual({
         kind: "check_failed",
         label: "Update refused",
      });
   });
   it("accounts decide over the check: any needs sign-in, else any ready", () => {
      const a = installed(check(true));
      expect(agentStatus(a, [{ auth: "ready" }, { auth: "needs_sign_in" }])).toEqual({
         kind: "needs_sign_in",
         label: "Needs sign-in",
      });
      expect(agentStatus(a, [{ auth: "unknown" }, { auth: "needs_sign_in" }]).kind).toBe(
         "needs_sign_in",
      );
      expect(agentStatus(a, [{ auth: "ready" }])).toEqual({ kind: "ready", label: "Ready" });
      expect(agentStatus(a, [{ auth: "unknown" }, { auth: "ready" }]).kind).toBe("ready");
   });
   it("no account seen yet: the check decides", () => {
      expect(agentStatus(installed(check(true)), [{ auth: "unknown" }]).kind).toBe("check_passed");
      expect(agentStatus(installed(check(true)), []).kind).toBe("check_passed");
      expect(agentStatus(installed(check(false)), [{ auth: "unknown" }]).kind).toBe("check_failed");
   });
});

describe("updateFor", () => {
   it("the registry lists another version: an update", () => {
      expect(updateFor(installed(), [entry()])?.version).toBe("1.1.0");
   });
   it("same version: none", () => {
      expect(updateFor(installed(), [entry({ version: "1.0.0" })])).toBeUndefined();
   });
   it("not installable on this machine: none", () => {
      expect(updateFor(installed(), [entry({ install_method: null })])).toBeUndefined();
   });
   it("a Custom Agent, or one the registry no longer lists: none", () => {
      expect(updateFor(installed({ source: { type: "custom" } }), [entry()])).toBeUndefined();
      expect(updateFor(installed(), [entry({ id: "other" })])).toBeUndefined();
   });
   it("no installed version: none", () => {
      expect(updateFor(installed({ version: null }), [entry()])).toBeUndefined();
   });
});

describe("filter", () => {
   const agents = [
      installed(),
      installed({ id: "custom-tool", name: "Shell Tool", source: { type: "custom" } }),
   ];
   it("empty filter keeps everything", () => {
      expect(filterInstalled(agents, "  ")).toHaveLength(2);
   });
   it("every word must match the name or id, case-insensitive", () => {
      expect(filterInstalled(agents, "fake").map((a) => a.id)).toEqual(["fake-acp"]);
      expect(filterInstalled(agents, "SHELL custom").map((a) => a.id)).toEqual(["custom-tool"]);
      expect(filterInstalled(agents, "fake shell")).toEqual([]);
   });
   it("registry entries also match the description", () => {
      const reg = [entry(), entry({ id: "other", name: "Other", description: "Writes poems" })];
      expect(filterRegistry(reg, "poems").map((r) => r.id)).toEqual(["other"]);
   });
});
