import type { LinearIssue, LinearIssueEntry, LinearSettings, LinearStatus } from "../generated";
import type { Transport } from "../transport/transport";
import { expectResult, run } from "./expect";

/** The Linear connection and settings. `refresh` asks Linear again instead of the 10 minute cache. */
export const linearStatus = async (transport: Transport, refresh = false): Promise<LinearStatus> =>
   (await expectResult(transport, { type: "LinearStatus", refresh }, "LinearStatus")).status;

/** Checks the key with Linear, stores it in the Keychain. A rejected key fails with `auth_required`. */
export const linearSetKey = async (transport: Transport, key: string): Promise<LinearStatus> =>
   (await expectResult(transport, { type: "LinearSetKey", key }, "LinearStatus")).status;

export const linearClearKey = async (transport: Transport): Promise<LinearStatus> =>
   (await expectResult(transport, { type: "LinearClearKey" }, "LinearStatus")).status;

/** Entries in the order of `keys`. Fails with `auth_required` without a key. */
export const lookupIssues = async (
   transport: Transport,
   keys: string[],
): Promise<LinearIssueEntry[]> =>
   (await expectResult(transport, { type: "LookupIssues", keys }, "LinearIssues")).issues;

/** Up to 25 issues: no query, the user's open assigned issues; a key, that issue; else a title search. */
export const searchIssues = async (
   transport: Transport,
   query: string | null = null,
): Promise<LinearIssue[]> =>
   (await expectResult(transport, { type: "SearchIssues", query }, "LinearSearch")).issues;

/** Calls back when the key or the settings changed (any window): read the status again, drop cached issues. */
export const linearChanged = (transport: Transport, onChange: () => void) =>
   transport.subscribeApp((e) => e.type === "LinearChanged" && onChange());

export const githubStatus = async (transport: Transport): Promise<string | null> =>
   (await expectResult(transport, { type: "GithubStatus" }, "GithubStatus")).login ?? null;

const DEFAULTS: Required<LinearSettings> = { prefixes: [], issue_context: true, agent_tools: true };

/** `linear.json` with defaults filled in. */
export async function getLinearSettings(transport: Transport): Promise<Required<LinearSettings>> {
   const r = await expectResult(transport, { type: "GetAppSetting", key: "linear" }, "Json");
   const v = (r.value ?? {}) as LinearSettings;
   return {
      prefixes: Array.isArray(v.prefixes) ? v.prefixes : DEFAULTS.prefixes,
      issue_context: v.issue_context ?? DEFAULTS.issue_context,
      agent_tools: v.agent_tools ?? DEFAULTS.agent_tools,
   };
}

export const setLinearSettings = (transport: Transport, s: LinearSettings) =>
   run(transport, { type: "SetAppSetting", key: "linear", value: s });
