import { describe, expect, it } from "vitest";
import { splitFrontmatter } from "./splitFrontmatter";

describe("splitFrontmatter", () => {
   it("reads text, lists and booleans and returns the body", () => {
      const r = splitFrontmatter(
         [
            "---",
            "name: demo",
            'description: "A demo, with a comma"',
            "tags: [one, 'two']",
            "draft: true",
            "authors:",
            "  - ann",
            "  - bob",
            "---",
            "# Title",
         ].join("\n"),
      );
      expect(r).toEqual({
         fields: [
            { key: "name", value: "demo" },
            { key: "description", value: "A demo, with a comma" },
            { key: "tags", value: ["one", "two"] },
            { key: "draft", value: true },
            { key: "authors", value: ["ann", "bob"] },
         ],
         body: "# Title",
      });
   });

   it("reads block scalars, folded lines, unindented lists and nested maps", () => {
      const r = splitFrontmatter(
         [
            "---",
            "a: |",
            "  one",
            "  two",
            "b: >",
            "  one",
            "  two",
            "c: one",
            "  two",
            "d:",
            "- x",
            "- y",
            "meta:",
            "  type: note",
            "---",
            "",
         ].join("\r\n"),
      );
      expect(r?.fields).toEqual([
         { key: "a", value: "one\ntwo" },
         { key: "b", value: "one two" },
         { key: "c", value: "one two" },
         { key: "d", value: ["x", "y"] },
         { key: "meta", value: "type: note" },
      ]);
   });

   it("leaves Markdown that only starts with a rule alone", () => {
      expect(splitFrontmatter("---\n\nSome text\n\n---\nmore")).toBeNull();
      expect(splitFrontmatter("---\nname: open block, not closed yet")).toBeNull();
      expect(splitFrontmatter("---\n---\nbody")).toBeNull();
      expect(splitFrontmatter("text\n---\nname: x\n---")).toBeNull();
   });
});
