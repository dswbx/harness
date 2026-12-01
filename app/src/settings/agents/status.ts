import type { AgentInfo, RegistryAgent } from "@harness/api";
import { matchesWords } from "../../composer/composer";

/** What the Status column shows for an installed Agent. */
export type AgentStatusKind =
   | "ready"
   | "needs_sign_in"
   | "check_passed"
   | "check_failed"
   | "unchecked";

/** Sign-in state of one account of an Agent, as seen in its Sessions. */
type AccountAuth = { auth: "unknown" | "ready" | "needs_sign_in" };

/**
 * The Status column of an installed Agent. Sign-in comes only from accounts (seen in real Sessions), never
 * from the conformance check: that runs in a throwaway HOME, so its `auth_required` says nothing about the
 * user's sign-in. Any account that needs a sign-in wins; else any signed-in account makes it ready.
 * With no account seen yet (or no account data), the last conformance check decides.
 */
export function agentStatus(
   a: AgentInfo,
   accounts?: AccountAuth[],
): { kind: AgentStatusKind; label: string } {
   if (accounts?.some((x) => x.auth === "needs_sign_in"))
      return { kind: "needs_sign_in", label: "Needs sign-in" };
   if (accounts?.some((x) => x.auth === "ready")) return { kind: "ready", label: "Ready" };
   const c = a.install?.check;
   if (!c) return { kind: "unchecked", label: "Not checked" };
   if (c.passed) return { kind: "check_passed", label: "Check passed" };
   // A refused update leaves the check of the new version on the record; the current version still runs.
   return {
      kind: "check_failed",
      label: c.version && c.version !== a.version ? "Update refused" : "Check failed",
   };
}

/** One line on an installed Agent's last conformance check. */
export function checkLine(a: AgentInfo): { text: string; ok: boolean } | null {
   const c = a.install?.check;
   if (!c) return null;
   if (c.passed) {
      return {
         ok: true,
         text: c.auth_required
            ? `v${c.version} check passed (sign-in needed)`
            : `v${c.version} check passed`,
      };
   }
   const first = (c.error ?? "").split("\n")[0];
   return { ok: false, text: `Update to v${c.version} was refused, check failed: ${first}` };
}

/** The registry id of an Agent installed from the ACP Registry; undefined for a Custom Agent. */
export const registryId = (a: AgentInfo): string | undefined =>
   a.source?.type === "registry" ? a.source.registry_id : undefined;

/** The registry entry of an installed Agent, if it came from the registry and the registry still lists it. */
export function registryEntry(a: AgentInfo, registry: RegistryAgent[]): RegistryAgent | undefined {
   const id = registryId(a);
   return id === undefined ? undefined : registry.find((r) => r.id === id);
}

/** The registry entry to update to: listed with another version than the installed one, and installable here. */
export function updateFor(a: AgentInfo, registry: RegistryAgent[]): RegistryAgent | undefined {
   const reg = registryEntry(a, registry);
   return reg && a.version && reg.version !== a.version && reg.install_method ? reg : undefined;
}

/** Installed Agents matching every word of the filter (name or id). */
export const filterInstalled = (agents: AgentInfo[], q: string) =>
   agents.filter((a) => matchesWords(q, a.name, a.id));

/** Registry entries matching every word of the filter (name, id or description). */
export const filterRegistry = (registry: RegistryAgent[], q: string) =>
   registry.filter((r) => matchesWords(q, r.name, r.id, r.description));
