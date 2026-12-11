import { describe, expect, it } from "vitest";
import type { LinearIssue, TaskSummary } from "../generated";
import { issueToNewTask, taskForIssue } from "./importTask";

const issue = (over: Partial<LinearIssue> = {}): LinearIssue => ({
   identifier: "HAR-1",
   title: "Title",
   url: "https://linear.app/harness/issue/HAR-1/title",
   state: { name: "Todo", type: "unstarted", color: "#fff" },
   priority: 0,
   priority_label: "No priority",
   assignee: null,
   project: null,
   team: { key: "HAR", name: "Harness" },
   labels: [],
   description: null,
   updated_at: "2026-01-01T00:00:00Z",
   ...over,
});
const state = (name: string, type: string) => issue({ state: { name, type, color: "#fff" } });

describe("issueToNewTask", () => {
   it("maps the state to a status", () => {
      const status = (i: LinearIssue) => issueToNewTask(i).status;
      expect(status(state("Triage", "triage"))).toBe("backlog");
      expect(status(state("Backlog", "backlog"))).toBe("backlog");
      expect(status(state("Todo", "unstarted"))).toBe("todo");
      expect(status(state("In Progress", "started"))).toBe("in_progress");
      expect(status(state("In Review", "started"))).toBe("in_review");
      expect(status(state("Code review", "started"))).toBe("in_review");
      expect(status(state("Done", "completed"))).toBe("done");
      expect(status(state("Canceled", "canceled"))).toBe("cancelled");
      expect(status(state("Weird", "other"))).toBe("todo");
      expect(status(state("Future", "something_new"))).toBe("todo");
   });

   it("maps the priority", () => {
      const p = (n: number) => issueToNewTask(issue({ priority: n })).priority;
      expect([0, 1, 2, 3, 4, 9].map(p)).toEqual([
         "none",
         "urgent",
         "high",
         "medium",
         "low",
         "none",
      ]);
   });

   it("takes title, body, upstream and props", () => {
      expect(issueToNewTask(issue({ description: "Body", project: "Reliability" }))).toEqual({
         title: "Title",
         body: "Body",
         priority: "none",
         status: "todo",
         upstream: { url: "https://linear.app/harness/issue/HAR-1/title" },
         props: { team: "HAR", project: "Reliability" },
      });
      expect(issueToNewTask(issue()).props).toEqual({ team: "HAR" });
   });

   it("keeps the whole description as the body", () => {
      const long = "A long description. ".repeat(500).trim();
      expect(issueToNewTask(issue({ description: long })).body).toBe(long);
   });

   it("keeps props within the limits", () => {
      const t = issueToNewTask(issue({ project: `A\nB ${"x".repeat(100)}` }));
      const v = t.props?.project ?? "";
      expect(v.length).toBe(64);
      expect(v).not.toContain("\n");
   });
});

describe("issueToNewTask emoji", () => {
   it("does not split a surrogate pair at the limit", () => {
      const t = issueToNewTask(issue({ project: `${"x".repeat(63)}😀tail` }));
      const v = t.props?.project ?? "";
      expect(v).toBe(`${"x".repeat(63)}😀`);
      expect(v).not.toMatch(/[\ud800-\udbff]$/);
   });
});

describe("taskForIssue", () => {
   const task = (id: string, url: string | null) =>
      ({ id, upstream: url ? { url } : null }) as TaskSummary;
   const tasks = [
      task("a", null),
      task("b", "https://github.com/o/r/pull/1"),
      task("c", "https://linear.app/harness/issue/HAR-42/old-slug"),
   ];
   it("finds the Task by key, URL or lower-case key", () => {
      expect(taskForIssue(tasks, "HAR-42")?.id).toBe("c");
      expect(taskForIssue(tasks, "har-42")?.id).toBe("c");
      expect(taskForIssue(tasks, "https://linear.app/harness/issue/HAR-42/new-slug")?.id).toBe("c");
      expect(taskForIssue(tasks, "HAR-43")).toBeUndefined();
   });
});
