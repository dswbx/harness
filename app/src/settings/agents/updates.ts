import {
   type AgentUpdate,
   type AgentUpdates,
   type AutoInstall,
   type CheckEvery,
   formatAgeAgo,
   type UpdateNotify,
   type UpdatePrefs,
} from "@harness/api";

/**
 * Updates that count for the banner and the Agents nav badge: not held, not skipped, and not just
 * finished (`updated` entries stay listed until the next check).
 */
export const countedUpdates = (u: AgentUpdates | null): AgentUpdate[] =>
   u?.updates.filter((x) => !x.held && !x.skipped && x.state.type !== "updated") ?? [];

/** Counted updates nobody acted on yet: available and not "Later". These show the gear dot and the toast. */
export const freshUpdates = (u: AgentUpdates | null): AgentUpdate[] =>
   countedUpdates(u).filter((x) => x.state.type === "available" && !x.later);

/** Counted updates waiting for working Sessions (`sessions: 0` is only queued behind another job). */
export const waitingUpdates = (u: AgentUpdates | null): AgentUpdate[] =>
   countedUpdates(u).filter((x) => x.state.type === "waiting" && x.state.sessions > 0);

/** The prefs with the core's defaults filled in. */
export const prefsOf = (p: UpdatePrefs | undefined): Required<UpdatePrefs> => ({
   check_every: p?.check_every ?? "every_6h",
   notify: p?.notify ?? "badge_toast",
   auto_install: p?.auto_install ?? "off",
});

/** Whether a found update is announced with a toast (else only the badge). */
export const toasts = (n: UpdateNotify | null) => n === "badge_toast" || n === "system";

export const CHECK_EVERY: { value: CheckEvery; label: string }[] = [
   { value: "hourly", label: "Every hour" },
   { value: "every_6h", label: "Every 6 hours" },
   { value: "daily", label: "Every day" },
   { value: "manual", label: "Only when I check" },
];

export const NOTIFY: { value: UpdateNotify; label: string }[] = [
   { value: "badge", label: "Badge only" },
   { value: "badge_toast", label: "Badge and toast" },
   { value: "system", label: "System notification" },
];

export const AUTO_INSTALL: { value: AutoInstall; label: string }[] = [
   { value: "off", label: "Off" },
   { value: "patch", label: "Patch updates only" },
   { value: "all", label: "All updates" },
];

/** "Last checked 12m ago", "Checking…", or "Not checked yet". */
export function checkedLine(u: AgentUpdates | null, now = Date.now()): string {
   if (u?.checking) return "Checking…";
   if (!u?.checked_ms) return "Not checked yet";
   return `Last checked ${formatAgeAgo(u.checked_ms, now)}`;
}

/** "Claude 1.2.0 · Codex 0.10.0": the toast's text. */
export const updateNames = (list: AgentUpdate[]) =>
   list.map((x) => `${x.name} ${x.latest}`).join(" · ");
