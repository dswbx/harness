import { describe, expect, it } from "vitest";
import type { LinearIssue } from "../generated";
import {
   ISSUE_CONTEXT_DESCRIPTION_MAX,
   ISSUE_CONTEXT_MAX,
   issueContextAttachment,
   issueContextMarkdown,
} from "./issueContext";

const issue = (n: number, description: string | null = null): LinearIssue => ({
   identifier: `HAR-${n}`,
   title: `Issue ${n}`,
   url: `https://linear.app/harness/issue/HAR-${n}/x`,
   state: { name: "In Progress", type: "started", color: "#fff" },
   priority: 2,
   priority_label: "High",
   assignee: "Sam Rivera",
   project: null,
   team: { key: "HAR", name: "Harness" },
   labels: [],
   description,
   updated_at: "2026-01-01T00:00:00Z",
});
const bytes = (s: string) => new TextEncoder().encode(s).length;

describe("issueContextMarkdown", () => {
   it("has a heading per issue with key, title, state, url and description", () => {
      const md = issueContextMarkdown([issue(1, "Do the thing."), issue(2)]);
      expect(md).toContain("## HAR-1: Issue 1");
      expect(md).toContain("- State: In Progress");
      expect(md).toContain("- URL: https://linear.app/harness/issue/HAR-1/x");
      expect(md).toContain("Do the thing.");
      expect(md).toContain("## HAR-2: Issue 2");
      expect(md).not.toContain("cut");
   });

   it("a long description is shortened, so the other issues still fit", () => {
      const md = issueContextMarkdown([issue(1, "a".repeat(20_000)), issue(2, "Second.")]);
      expect(md).toContain(`${"a".repeat(ISSUE_CONTEXT_DESCRIPTION_MAX - 1)}…`);
      expect(md).not.toContain("a".repeat(ISSUE_CONTEXT_DESCRIPTION_MAX));
      expect(md).toContain("## HAR-2: Issue 2");
      expect(md).toContain("Second.");
      expect(md).not.toContain("cut");
   });

   it("closes a code fence a cut left open", () => {
      const code = `\`\`\`\n${"x = 1;\n".repeat(300)}\`\`\``;
      const md = issueContextMarkdown([issue(1, code), issue(2, "Second.")]);
      const fences = md.split("\n").filter((l) => l.startsWith("```")).length;
      expect(fences % 2).toBe(0);
      expect(md.indexOf("## HAR-2")).toBeGreaterThan(
         md.lastIndexOf("```", md.indexOf("## HAR-2")) - 1,
      );
      const many = Array.from({ length: 30 }, (_, n) => issue(n + 1, `\`\`\`\n${"y".repeat(400)}`));
      const cut = issueContextMarkdown(many);
      expect(bytes(cut)).toBeLessThanOrEqual(ISSUE_CONTEXT_MAX);
      expect(cut.split("\n").filter((l) => l.startsWith("```")).length % 2).toBe(0);
   });

   it("caps the total at 4 KB, cleanly, and says so", () => {
      const many = Array.from({ length: 30 }, (_, n) => issue(n + 1, "é".repeat(500)));
      const md = issueContextMarkdown(many);
      expect(bytes(md)).toBeLessThanOrEqual(ISSUE_CONTEXT_MAX);
      expect(md).toContain("cut");
      expect(md).not.toContain("�");
   });
});

describe("issueContextAttachment", () => {
   it("is a Markdown data attachment", () => {
      const a = issueContextAttachment([issue(1, "Café ✓")]);
      expect(a).toMatchObject({ type: "data", name: "linear-issues.md", mime: "text/markdown" });
      const data = a.type === "data" ? a.data : "";
      const text = new TextDecoder().decode(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
      expect(text).toContain("Café ✓");
   });
});
