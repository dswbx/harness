import type { AgentInfo, RegistryAgent } from "../../generated";

const DAY = 24 * 60 * 60 * 1000;

/**
 * `?agents=demo`: installed Agents for the Settings › Agents preview. Claude is one version behind the
 * registry fixture (1.1.0, previous 1.0.0, so it shows an update and a rollback); Codex is current.
 */
export function demoAgents(now = Date.now()): AgentInfo[] {
   return [
      {
         id: "claude-acp",
         name: "Claude",
         command: "npx",
         args: ["claude-acp@1.1.0"],
         env: {},
         source: { type: "registry", registry_id: "claude-acp" },
         version: "1.1.0",
         icon: null,
         install: {
            sha256: null,
            unverified: false,
            previous: { version: "1.0.0", command: "npx", args: ["claude-acp@1.0.0"], env: {} },
            held: false,
            check: {
               version: "1.1.0",
               passed: true,
               auth_required: false,
               error: null,
               at_ms: now - 3 * DAY,
            },
         },
      },
      {
         id: "codex-acp",
         name: "Codex",
         command: "/Users/me/.harness/agents/codex-acp/0.9.1/codex-acp",
         args: [],
         env: {},
         source: { type: "registry", registry_id: "codex-acp" },
         version: "0.9.1",
         icon: null,
         install: {
            sha256: "3f2a9c41d0b7e85a6c1f4e2d9b8a7c6e5f4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b",
            unverified: false,
            previous: null,
            held: false,
            check: {
               version: "0.9.1",
               passed: true,
               auth_required: false,
               error: null,
               at_ms: now - DAY,
            },
         },
      },
   ];
}

/** A made-up ACP Registry Agent for `?agents=updating`, one version ahead of the installed one. */
export const KESTREL_REGISTRY: Omit<RegistryAgent, "installed_version"> = {
   id: "kestrel-acp",
   name: "Kestrel",
   version: "2.4.0",
   description: "A made-up coding agent for previews",
   icon: null,
   website: "https://example.com/kestrel",
   install_method: "binary",
};

/** An installed registry Agent at `version`, its conformance check passed at `at_ms`. */
function registryAgent(
   id: string,
   name: string,
   version: string,
   command: string,
   at_ms: number,
): AgentInfo {
   return {
      id,
      name,
      command,
      args: command === "npx" ? [`${id}@${version}`] : [],
      env: {},
      source: { type: "registry", registry_id: id },
      version,
      icon: null,
      install: {
         sha256: null,
         unverified: false,
         previous: null,
         held: false,
         check: { version, passed: true, auth_required: false, error: null, at_ms },
      },
   };
}

/**
 * `?agents=updating`: the demo Agents plus OpenCode 0.4.2 (registry 0.5.0) and the made-up Kestrel 2.3.0
 * (registry 2.4.0), so several updates are listed at once.
 */
export function updatingAgents(now = Date.now()): AgentInfo[] {
   return [
      ...demoAgents(now),
      registryAgent("opencode", "OpenCode", "0.4.2", "npx", now - 2 * DAY),
      registryAgent(
         "kestrel-acp",
         "Kestrel",
         "2.3.0",
         "/Users/me/.harness/agents/kestrel-acp/2.3.0/kestrel",
         now - 5 * DAY,
      ),
   ];
}
