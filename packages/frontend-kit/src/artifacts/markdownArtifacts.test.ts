import { describe, expect, it } from "vitest";
import { markdownArtifacts, markdownTitle } from "./markdownArtifacts";

describe("markdownTitle", () => {
   const text = "Last runs:\n\n| A |\n| --- |\n| 1 |\n\nFlow:\n\n```mermaid\ngraph TD\n```\n";
   it("finds the title by kind and source", () => {
      expect(markdownTitle(text, "table", "| A |\n| --- |\n| 1 |")).toBe("Last runs");
      expect(markdownTitle(text, "diagram", "graph TD")).toBe("Flow");
   });
   it("has none for unknown source", () => {
      expect(markdownTitle(text, "diagram", "graph LR")).toBeUndefined();
   });
});

describe("markdownArtifacts", () => {
   it("finds mermaid fences and tables, named by the prose before them, skipping other code", () => {
      const text = [
         "The flow:",
         "```mermaid",
         "flowchart TD",
         "  A --> B",
         "```",
         "Last **20** CI runs:",
         "",
         "| Test | Fails |",
         "| --- | ---: |",
         "| pays | 6 |",
         "| refunds | 1 |",
         "",
         "```md",
         "| not | a table |",
         "| --- | --- |",
         "```",
         "```mermaid",
         "---",
         "title: Lifecycle",
         "---",
         "sequenceDiagram",
         "  A->>B: hi",
         "```",
      ].join("\n");
      expect(
         markdownArtifacts(text).map(({ kind, title, sub, index }) => ({
            kind,
            title,
            sub,
            index,
         })),
      ).toEqual([
         { kind: "diagram", title: "The flow", sub: "Mermaid · flowchart", index: 0 },
         { kind: "table", title: "Last 20 CI runs", sub: "Table · 2 columns, 2 rows", index: 0 },
         { kind: "diagram", title: "Lifecycle", sub: "Mermaid · sequence", index: 1 },
      ]);
   });

   it("names a table without prose by its columns", () => {
      expect(markdownArtifacts("| A | B |\n|---|---|\n| 1 | 2 |")[0]?.title).toBe("A, B");
   });
});
