import type { LinearIssue, LinearIssueRef } from "@harness/api";
import { describe, expect, it } from "vitest";
import { makeLink } from "../doc/link";
import { emptyDoc } from "../doc/parse";
import type { CanvasDoc, CanvasElement } from "../doc/schema";
import { isDepLine } from "./deps";
import { linearEdges, linksByIssue, relatedNotOnBoard } from "./linearLinks";

// Made-up issues of a made-up team.

const url = (key: string) => `https://linear.app/acme/issue/${key}/a-slug`;
const ref = (key: string): LinearIssueRef => ({
   identifier: key,
   url: url(key),
   title: `Issue ${key}`,
});

const issue = (key: string, rest: Partial<LinearIssue> = {}): LinearIssue => ({
   identifier: key,
   title: `Issue ${key}`,
   url: url(key),
   state: { name: "Todo", type: "unstarted", color: "#888888" },
   priority: 0,
   priority_label: "No priority",
   assignee: null,
   project: null,
   team: { key: "ACM", name: "Acme" },
   labels: [],
   description: null,
   updated_at: "2026-01-01T00:00:00Z",
   ...rest,
});

const link = (key: string, x = 0, display: "card" | "link" = "card") => {
   const el = makeLink(url(key), { x, y: 0 }, display);
   return { ...el, id: `l-${key}-${x}` } as CanvasElement;
};
const docOf = (...els: CanvasElement[]): CanvasDoc => ({ ...emptyDoc(), elements: els });
const lookup = (...issues: LinearIssue[]) => {
   const m = new Map(issues.map((i) => [i.identifier, i]));
   return (key: string) => m.get(key);
};

describe("linksByIssue", () => {
   it("maps each issue key to its first Linear link; other links are skipped", () => {
      const other = {
         ...link("ACM-9"),
         id: "web",
         url: "https://example.test/page",
      } as CanvasElement;
      const d = docOf(link("ACM-1", 0), link("ACM-1", 500), link("ACM-2", 0, "link"), other);
      expect([...linksByIssue(d)]).toEqual([
         ["ACM-1", "l-ACM-1-0"],
         ["ACM-2", "l-ACM-2-0"],
      ]);
   });
});

describe("linearEdges", () => {
   it("draws parent -> sub-issue and blocker -> blocked, from either side, each once", () => {
      const d = docOf(link("ACM-1"), link("ACM-2"), link("ACM-3"));
      const lines = linearEdges(
         d,
         lookup(
            issue("ACM-1", { children: [ref("ACM-2")], blocks: [ref("ACM-3")] }),
            issue("ACM-2", { parent: ref("ACM-1") }),
            issue("ACM-3", { blocked_by: [ref("ACM-1")] }),
         ),
      );
      expect(lines.map(({ from, to, kind }) => ({ from, to, kind }))).toEqual([
         { from: "l-ACM-1-0", to: "l-ACM-2-0", kind: "sub_issue" },
         { from: "l-ACM-1-0", to: "l-ACM-3-0", kind: "blocks" },
      ]);
      // Ids never pass as Dependency Lines (no toolbar, no delete).
      for (const l of lines) {
         expect(l.id.startsWith("lin:")).toBe(true);
         expect(isDepLine(l.id)).toBe(false);
      }
   });

   it("needs one side cached and both links on the board; missing fields are empty", () => {
      const d = docOf(link("ACM-1"), link("ACM-2"));
      // Only the sub-issue is cached: its `parent` still draws the line.
      expect(linearEdges(d, lookup(issue("ACM-2", { parent: ref("acm-1") })))).toHaveLength(1);
      // Nothing cached, or the other issue has no link.
      expect(linearEdges(d, lookup())).toEqual([]);
      expect(linearEdges(d, lookup(issue("ACM-1", { children: [ref("ACM-5")] })))).toEqual([]);
      expect(linearEdges(d, lookup(issue("ACM-1"), issue("ACM-2")))).toEqual([]);
   });
});

describe("relatedNotOnBoard", () => {
   it("parent and blockers go left, sub-issues right; not what it blocks, nor issues on the board", () => {
      const d = docOf(link("ACM-1"), link("ACM-4"));
      const i = issue("ACM-1", {
         parent: ref("ACM-2"),
         blocked_by: [ref("ACM-3"), ref("ACM-4"), ref("ACM-2")],
         children: [ref("ACM-5")],
         blocks: [ref("ACM-6")],
      });
      const r = relatedNotOnBoard(d, i);
      expect(r.left.map((x) => x.identifier)).toEqual(["ACM-2", "ACM-3"]);
      expect(r.right.map((x) => x.identifier)).toEqual(["ACM-5"]);
   });

   it("an issue without relations has none", () => {
      expect(relatedNotOnBoard(docOf(link("ACM-1")), issue("ACM-1"))).toEqual({
         left: [],
         right: [],
      });
   });
});
