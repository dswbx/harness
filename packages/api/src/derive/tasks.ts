import type { TaskDepKind, TaskPriority, TaskStatus, TaskSummary } from "../generated";

// Pure helpers over the Task list (ADR 0028), shared by the sidebar and Frontends (ADR 0012).

/** Each status as the user reads it, in menu order. */
export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
   backlog: "Backlog",
   todo: "Todo",
   in_progress: "In progress",
   in_review: "In review",
   blocked: "Blocked",
   done: "Done",
   cancelled: "Cancelled",
};

const STATUSES = new Set<unknown>(Object.keys(TASK_STATUS_LABEL));
const PRIORITIES = new Set<unknown>([
   "none",
   "low",
   "medium",
   "high",
   "urgent",
] satisfies TaskPriority[]);

/** Whether `v` is a status value (for parsing tool input and output). */
export const isTaskStatus = (v: unknown): v is TaskStatus => STATUSES.has(v);
export const isTaskPriority = (v: unknown): v is TaskPriority => PRIORITIES.has(v);

/** Not done and not cancelled. */
export function isOpen(status: TaskStatus): boolean {
   return status !== "done" && status !== "cancelled";
}

/** How many Tasks are open. */
export function openCount(tasks: readonly Pick<TaskSummary, "status">[]): number {
   return tasks.filter((t) => isOpen(t.status)).length;
}

/** A due date (`YYYY-MM-DD`) before `today` (`YYYY-MM-DD`, see `localDay`). */
export function isOverdue(due: string | null, today: string): boolean {
   return due !== null && due < today;
}

/** How many open Tasks are due today or overdue. */
export function dueCount(
   tasks: readonly Pick<TaskSummary, "status" | "due">[],
   today: string,
): number {
   return tasks.filter((t) => isOpen(t.status) && t.due !== null && t.due <= today).length;
}

/** The direct children of `parentId` (null: the top level), by `order`. */
export function childrenOf<T extends Pick<TaskSummary, "parent_id" | "order">>(
   tasks: readonly T[],
   parentId: string | null,
): T[] {
   return tasks.filter((t) => t.parent_id === parentId).sort((a, b) => a.order - b.order);
}

/** Done and total direct children of a topic (a Task with children); cancelled ones do not count. */
export function topicProgress(
   tasks: readonly Pick<TaskSummary, "parent_id" | "status">[],
   id: string,
): { done: number; total: number } {
   const kids = tasks.filter((t) => t.parent_id === id && t.status !== "cancelled");
   return { done: kids.filter((t) => t.status === "done").length, total: kids.length };
}

/** A short id for an upstream link: Linear `ABC-123`, GitHub `#123`; null for other links. */
export function upstreamId(url: string): string | null {
   const linear = /^https?:\/\/linear\.app\/[^/]+\/issue\/([a-z][a-z0-9]*-\d+)(?:[/?#]|$)/i.exec(
      url,
   );
   if (linear?.[1]) return linear[1].toUpperCase();
   const github = /^https?:\/\/github\.com\/[^/]+\/[^/]+\/(?:issues|pull)\/(\d+)(?:[/?#]|$)/.exec(
      url,
   );
   if (github?.[1]) return `#${github[1]}`;
   return null;
}

/**
 * An upstream link as the core takes it: `http://` or `https://`, with `https://` added when no
 * scheme is given (`linear.app/x` -> `https://linear.app/x`). Null for another scheme
 * (`javascript:`, `file:`), an empty host or spaces.
 */
export function webLink(input: string): string | null {
   const url = input.trim();
   if (!url) return null;
   const m = /^([a-z][a-z0-9+.-]*):/i.exec(url);
   // `localhost:3000/x` has no scheme: a number after the colon is a port.
   const scheme = m && !/^\d/.test(url.slice(m[0].length)) ? m[1]?.toLowerCase() : null;
   const full = scheme ? url : `https://${url}`;
   if (scheme && scheme !== "http" && scheme !== "https") return null;
   const rest = full.replace(/^https?:\/\//i, "");
   if (rest === full || !rest.replace(/^\/+/, "") || /\s/.test(rest)) return null;
   return full;
}

/** A local date as `YYYY-MM-DD`, the format of `due`. */
export function localDay(d: Date = new Date()): string {
   const p = (n: number) => String(n).padStart(2, "0");
   return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

type DepTask = Pick<TaskSummary, "id" | "deps">;

/** The tasks `id` waits on through a dependency of `kind`, in dep order; missing ids are skipped. */
function depTargets<T extends DepTask>(tasks: readonly T[], id: string, kind: TaskDepKind): T[] {
   const byId = new Map(tasks.map((t) => [t.id, t]));
   const from = byId.get(id);
   if (!from) return [];
   return from.deps.flatMap((d) => {
      const t = d.kind === kind ? byId.get(d.id) : undefined;
      return t ? [t] : [];
   });
}

/** The tasks that have a dependency of `kind` on `id`. */
function depSources<T extends DepTask>(tasks: readonly T[], id: string, kind: TaskDepKind): T[] {
   return tasks.filter((t) => t.deps.some((d) => d.id === id && d.kind === kind));
}

/** The tasks `id` waits on (its `blocks` dependencies). */
export const blockedBy = <T extends DepTask>(tasks: readonly T[], id: string): T[] =>
   depTargets(tasks, id, "blocks");

/** The tasks that wait on `id`. */
export const blocks = <T extends DepTask>(tasks: readonly T[], id: string): T[] =>
   depSources(tasks, id, "blocks");

/** The tasks `id` follows (its `follow_up` dependencies). */
export const followsOf = <T extends DepTask>(tasks: readonly T[], id: string): T[] =>
   depTargets(tasks, id, "follow_up");

/** The tasks that follow `id`. */
export const followedBy = <T extends DepTask>(tasks: readonly T[], id: string): T[] =>
   depSources(tasks, id, "follow_up");

/** How many of the tasks `id` waits on are still open ("waits on N"). */
export function openBlockers(
   tasks: readonly (DepTask & Pick<TaskSummary, "status">)[],
   id: string,
): number {
   return blockedBy(tasks, id).filter((t) => isOpen(t.status)).length;
}

/**
 * Whether a dependency of `from` on `to` (of either kind) would make a loop: `from === to`, or
 * `to` already depends on `from` through a chain of either kind. As the core's `check_deps`.
 */
export function wouldLoop(tasks: readonly DepTask[], from: string, to: string): boolean {
   if (from === to) return true;
   const byId = new Map(tasks.map((t) => [t.id, t]));
   const seen = new Set<string>();
   const todo = [to];
   for (let at = todo.pop(); at !== undefined; at = todo.pop()) {
      if (at === from) return true;
      if (seen.has(at)) continue;
      seen.add(at);
      for (const d of byId.get(at)?.deps ?? []) todo.push(d.id);
   }
   return false;
}

/** The prop keys in use, sorted and unique. */
export function propKeys(tasks: readonly Pick<TaskSummary, "props">[]): string[] {
   return [...new Set(tasks.flatMap((t) => Object.keys(t.props)))].sort();
}

/** Whether a task is part of a Session: created in it (`origin_session_id`) or linked to it (`sessions`). */
export function inSession(
   task: Pick<TaskSummary, "origin_session_id" | "sessions">,
   sessionId: string,
): boolean {
   return (
      task.origin_session_id === sessionId || task.sessions.some((l) => l.session_id === sessionId)
   );
}
