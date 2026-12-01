import type { AgentInfo } from "../../generated";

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
