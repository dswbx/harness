// A Linear issue as a new Task, and the Task that already links an issue.

import type { NewTask } from "../client/tasks";
import type { LinearIssue, TaskPriority, TaskStatus, TaskSummary } from "../generated";
import { issueKeyOfUrl } from "./issueRefs";

const PRIORITY: Record<number, TaskPriority> = {
   1: "urgent",
   2: "high",
   3: "medium",
   4: "low",
};

/** Linear priority number to Task priority (0 and unknown: none). */
export const issuePriority = (n: number): TaskPriority => PRIORITY[n] ?? "none";

/** Linear state to Task status: by state type, `in_review` for a started state named like "In Review". */
export function issueStatus(state: LinearIssue["state"]): TaskStatus {
   switch (state.type) {
      case "triage":
      case "backlog":
         return "backlog";
      case "started":
         return /review/i.test(state.name) ? "in_review" : "in_progress";
      case "completed":
         return "done";
      case "canceled":
         return "cancelled";
      default:
         return "todo";
   }
}

/** Task property limits (ADR 0029): keys `a-z0-9_-` 1 to 32 chars, values 1 to 64 chars on one line. */
const propKey = (s: string) =>
   s
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "")
      .slice(0, 32);
const propValue = (s: string) =>
   Array.from(s.replace(/\s+/g, " ").trim()).slice(0, 64).join("").trim();

/** The Task a Linear issue imports as. Pass `sessionId` etc. on top as needed. */
export function issueToNewTask(issue: LinearIssue): NewTask {
   const props: Record<string, string> = {};
   const set = (k: string, v: string | null) => {
      const key = propKey(k);
      const value = v ? propValue(v) : "";
      if (key && value) props[key] = value;
   };
   set("team", issue.team.key);
   set("project", issue.project);
   return {
      title: issue.title,
      body: issue.description,
      priority: issuePriority(issue.priority),
      status: issueStatus(issue.state),
      upstream: { url: issue.url },
      props,
   };
}

/** The Task whose upstream is this issue (by key, so a slug or workspace in the URL does not matter). `keyOrUrl`: a key or a Linear URL. */
export function taskForIssue(
   tasks: readonly TaskSummary[],
   keyOrUrl: string,
): TaskSummary | undefined {
   const key = (issueKeyOfUrl(keyOrUrl) ?? keyOrUrl).trim().toUpperCase();
   return tasks.find((t) => t.upstream && issueKeyOfUrl(t.upstream.url) === key);
}
