import {
   type GitToolSummary,
   type SubSessionToolSummary,
   subagentState,
   type TaskToolChanges,
   type TaskToolSummary,
   type ToolRefFacts,
   toolDetail,
} from "@harness/api";
import { formatDuration } from "@harness/frontend-kit";
import { diffLines } from "../changes/diff";
import { PRIORITY_LABEL } from "../tasks/PriorityMenu";
import { STATUS_LABEL } from "../tasks/StatusMenu";
import type { ChatSubagent, Tool } from "./group";
import {
   gitSummary,
   type StepState,
   stepLabel,
   subSessionSummary,
   taskSummary,
   toolSearchTools,
} from "./label";
import { hasRaw } from "./raw";

/** Which icon a step shows; the Trace display maps it to a component. */
export type StepIcon =
   | "bot"
   | "failed"
   | "git_commit"
   | "git_push"
   | "pr_create"
   | "git_status"
   | "git_diff"
   | "list_branches"
   | "blocks"
   | "plug"
   | "read"
   | "edit"
   | "delete"
   | "move"
   | "search"
   | "execute"
   | "think"
   | "fetch"
   | "switch_mode"
   | "tasks"
   | "wrench";

const GIT_ICONS = new Set<string>([
   "git_commit",
   "git_push",
   "pr_create",
   "git_status",
   "git_diff",
   "list_branches",
]);
const KIND_ICONS = new Set<string>([
   "read",
   "edit",
   "delete",
   "move",
   "search",
   "execute",
   "think",
   "fetch",
   "switch_mode",
]);

/** A sub session that is not idle (`session_wait`, `session_list`). */
export const SUB_STATUS = { needs_attention: "needs attention", working: "still working" } as const;

const APPROVAL_META = {
   you: "allowed by you",
   rule: "allowed by rule",
   auto: "auto mode",
   denied: "denied",
} as const;

/** A chip after a step's title: text, or `+a -d` line counts (green and red). */
export type StepMeta = string | { add: number; del: number };

/** What a step opens to; `none` when it has nothing to show (the line has no toggle). */
export type StepBody =
   | { kind: "none" }
   | { kind: "subagent"; subagent: ChatSubagent }
   | { kind: "subSession"; summary: SubSessionToolSummary }
   | { kind: "tasks"; summary: TaskToolSummary }
   | { kind: "toolSearch"; tools: ToolRefFacts[] }
   | { kind: "commit"; message: string; hash: string | undefined }
   | { kind: "pr"; title: string; body: string; meta: string | undefined; url: string | undefined }
   | { kind: "call" };

export type StepView = {
   state: StepState;
   /** The line's status mark: running shimmer, error colour, dimmed. */
   lineStatus: "running" | "error" | "pending" | undefined;
   icon: StepIcon;
   verb: string;
   detail: string;
   /** Short commit hash, shown as a badge after the title. */
   hash: string | undefined;
   metas: StepMeta[];
   body: StepBody;
};

export type StepViewInput = {
   tool: Tool;
   /** What this call started, when it started a subagent. */
   subagent?: ChatSubagent;
   /** A Turn is running. */
   active: boolean;
   /** The Turn waits for the user (a permission or plan is pending). */
   waiting: boolean;
};

/** `+3 -1` over the call's diffs. */
export function diffStat(tool: Tool): { add: number; del: number } | null {
   let add = 0;
   let del = 0;
   for (const b of tool.content) {
      if (b.type !== "diff") continue;
      for (const l of diffLines(b.oldText as string | null, String(b.newText ?? ""))) {
         if (l.op === "+") add++;
         else if (l.op === "-") del++;
      }
   }
   return add || del ? { add, del } : null;
}

function iconOf(
   tool: Tool,
   state: StepState,
   subagent: ChatSubagent | undefined,
   sub: SubSessionToolSummary | null,
   task: TaskToolSummary | null,
   loaded: ToolRefFacts[] | null,
): StepIcon {
   if (subagent) return "bot";
   if (state === "failed") return "failed";
   if (tool.harnessTool && GIT_ICONS.has(tool.harnessTool)) return tool.harnessTool as StepIcon;
   if (sub) return "bot";
   if (task) return "tasks";
   if (loaded) return "blocks";
   if (tool.harnessTool || toolDetail(tool).mcp) return "plug";
   return KIND_ICONS.has(tool.kind ?? "") ? (tool.kind as StepIcon) : "wrench";
}

function metasOf(
   tool: Tool,
   state: StepState,
   subagent: ChatSubagent | undefined,
   denied: boolean,
   git: GitToolSummary | null,
   sub: SubSessionToolSummary | null,
   task: TaskToolSummary | null,
): StepMeta[] {
   // Live count for a subagent (never its last call: a long one pushed the title out).
   const n = subagent?.calls.length ?? 0;
   const approval = tool.approval && !subagent ? APPROVAL_META[tool.approval] : null;
   const metas: (StepMeta | false | null | undefined)[] = subagent
      ? [`${n} tool call${n === 1 ? "" : "s"}`]
      : state === "failed"
        ? [git?.error ?? sub?.error ?? task?.error ?? "failed"]
        : denied
          ? ["denied"]
          : state === "pending"
            ? ["stopped"]
            : [
                 git?.number !== undefined && `#${git.number}`,
                 git?.draft && "draft",
                 git?.changed !== undefined && `${git.changed} changed`,
                 git?.count !== undefined && `${git.count} branch${git.count === 1 ? "" : "es"}`,
                 git?.additions !== undefined && { add: git.additions, del: git.deletions ?? 0 },
                 sub?.sessions &&
                    `${sub.sessions.length} sub session${sub.sessions.length === 1 ? "" : "s"}`,
                 sub?.status && sub.status !== "idle" && SUB_STATUS[sub.status],
                 sub?.durationMs !== undefined && formatDuration(sub.durationMs),
                 ...(task?.changes ? changeMetas(task.changes) : []),
                 diffStat(tool),
                 approval,
              ];
   return metas.filter((m): m is StepMeta => !!m);
}

/** What a `task_update` changed, in words: `In review`, `moved under t3`, `due cleared`. */
export function changeMetas(c: TaskToolChanges): string[] {
   return [
      c.status && STATUS_LABEL[c.status],
      c.priority &&
         (c.priority === "none" ? PRIORITY_LABEL.none : `${PRIORITY_LABEL[c.priority]} priority`),
      c.due !== undefined && (c.due ? `due ${c.due}` : "due cleared"),
      c.parent !== undefined && (c.parent ? `moved under ${c.parent}` : "moved to top level"),
      c.title && "renamed",
      c.body && "description",
   ].filter((m): m is string => !!m);
}

/** `#176 · main ← branch`: what a PR step's frame header says. */
function prMeta(g: GitToolSummary): string | undefined {
   const range = g.base && g.head ? `${g.base} ← ${g.head}` : undefined;
   return (
      [g.number !== undefined ? `#${g.number}` : undefined, range].filter(Boolean).join(" · ") ||
      undefined
   );
}

/** Everything the Trace display shows of one tool call, derived in one place. */
export function stepView({ tool, subagent, active, waiting }: StepViewInput): StepView {
   const denied = !subagent && tool.approval === "denied";
   const state: StepState = subagent
      ? subagentState(tool, subagent, active && !waiting)
      : denied
        ? "pending"
        : tool.status === "failed"
          ? "failed"
          : tool.status === "completed"
            ? "done"
            : active
              ? "running"
              : "pending";
   const git = subagent ? null : gitSummary(tool);
   const sub = subagent ? null : subSessionSummary(tool);
   const task = subagent ? null : taskSummary(tool);
   const loaded = subagent ? null : toolSearchTools(tool);
   const { verb, detail } = stepLabel(tool, state, !!subagent);
   const message = tool.commitMessage ?? "";
   const pr = git?.prTitle && tool.harnessTool === "pr_create" ? git : null;
   const hasBody = !!subagent || !!message || !!pr || tool.content.length > 0 || hasRaw(tool);
   const body: StepBody = !hasBody
      ? { kind: "none" }
      : subagent
        ? { kind: "subagent", subagent }
        : sub
          ? { kind: "subSession", summary: sub }
          : task
            ? { kind: "tasks", summary: task }
            : loaded?.length
              ? { kind: "toolSearch", tools: loaded }
              : message
                ? { kind: "commit", message, hash: git?.hash }
                : pr
                  ? {
                       kind: "pr",
                       title: pr.prTitle ?? "",
                       body: pr.prBody ?? "",
                       meta: prMeta(pr),
                       url: pr.url,
                    }
                  : { kind: "call" };
   return {
      state,
      lineStatus:
         state === "running"
            ? "running"
            : state === "failed"
              ? "error"
              : state === "pending"
                ? "pending"
                : undefined,
      icon: iconOf(tool, state, subagent, sub, task, loaded),
      verb,
      detail,
      hash: git?.hash,
      metas: metasOf(tool, state, subagent, denied, git, sub, task),
      body,
   };
}
