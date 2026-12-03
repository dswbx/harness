import { describe, expect, it } from "vitest";
import {
   formatReviewComments,
   parseReviewComments,
   type ReviewComment,
   withReviewComments,
} from "../state/reviewCommentText";

const diff = (over: Partial<ReviewComment> = {}): ReviewComment =>
   ({
      id: "d",
      path: "src/a.ts",
      line: 12,
      side: "new",
      code: "const x = 1;",
      text: "Rename this",
      ...over,
   }) as ReviewComment;
const from = (
   source: "plan" | "artifact",
   q: string,
   text: string,
   label?: string,
): ReviewComment => ({
   id: "s",
   kind: "quote",
   quote: q,
   text,
   source,
   ...(label && { label }),
});
const file = (over: Partial<ReviewComment> = {}): ReviewComment =>
   ({
      id: "f",
      kind: "file",
      path: "src/b.ts",
      line: 7,
      code: "let y = 2;",
      text: "Why let?",
      ...over,
   }) as ReviewComment;
const quote = (q: string, text: string, side = false): ReviewComment => ({
   id: "q",
   kind: "quote",
   quote: q,
   text,
   ...(side && { source: "side_thread" as const }),
});

/** Parsed comments without ids, for comparing to the input. */
const roundTrip = (text: string, comments: ReviewComment[]) => {
   const p = parseReviewComments(withReviewComments(text, comments));
   return { text: p.text, comments: p.comments.map(({ id: _, ...c }) => c) };
};
const noIds = (cs: ReviewComment[]) => cs.map(({ id: _, ...c }) => c);

describe("withReviewComments", () => {
   it("puts the comments first, then the text after a separator", () => {
      expect(withReviewComments("  Fix it  ", [quote("hello", "why?")])).toBe(
         "Comments on the conversation:\n\n> hello\n\nwhy?\n\n---\n\nFix it",
      );
   });

   it("has no separator when one side is empty", () => {
      expect(withReviewComments("Fix it", [])).toBe("Fix it");
      expect(withReviewComments("", [quote("hello", "")])).toBe(
         "Comments on the conversation:\n\n> hello",
      );
   });

   it("keeps a leading slash command first", () => {
      expect(withReviewComments("/review now", [quote("hello", "why?")])).toBe(
         "/review now\n\nComments on the conversation:\n\n> hello\n\nwhy?",
      );
   });
});

describe("file comments", () => {
   it("format as path:line with no side, in the review section", () => {
      expect(formatReviewComments([diff(), file()])).toBe(
         "Review comments:\n\nsrc/a.ts:12 (new)\n```\nconst x = 1;\n```\nRename this\n\nsrc/b.ts:7\n```\nlet y = 2;\n```\nWhy let?",
      );
   });

   it("round-trip mixed with diff and quote comments", () => {
      const cs = [
         file(),
         diff(),
         file({ path: "dir/c (old).rs", line: 1, code: "fn a() {}\n\n`x`", text: "Two\n\nparas" }),
         quote("hello", "why?"),
      ];
      expect(roundTrip("Do it", cs)).toEqual({ text: "Do it", comments: noIds(cs) });
   });
});

describe("core comment ids", () => {
   it("go in the head of a diff and a file line, so the Agent can resolve them", () => {
      const text = formatReviewComments([diff({ id: "c3" }), file({ id: "c4" })]);
      expect(text).toContain("src/a.ts:12 (new) [c3]\n");
      expect(text).toContain("src/b.ts:7 [c4]\n");
   });

   it("are not written for a draft's own id", () => {
      expect(formatReviewComments([diff({ id: "3f2" })])).toContain("src/a.ts:12 (new)\n");
   });

   it("parse back with the id, and old messages without one keep parsing", () => {
      const cs = [diff({ id: "c3" }), file({ id: "c12", path: "x (new).ts" })];
      const p = parseReviewComments(withReviewComments("go", cs));
      expect(p.comments).toEqual(cs);
      expect(p.text).toBe("go");
      const old = parseReviewComments("Review comments:\n\nsrc/a.ts:12 (new)\n```\nx\n```\nhi");
      expect(old.comments).toEqual([
         { id: "0", path: "src/a.ts", line: 12, side: "new", code: "x", text: "hi" },
      ]);
   });
});

describe("parseReviewComments", () => {
   it("round-trips all sections and the text", () => {
      const cs = [
         diff(),
         diff({
            path: "b.rs",
            line: 3,
            side: "old",
            code: "fn a() {}\n\nfn b() {}",
            text: "Two\n\nparas",
         }),
         quote("line one\n\nline three", "A **bold** comment"),
         quote("just a quote", ""),
         quote("from side", "take this", true),
      ];
      expect(roundTrip("Please fix\n\nall of these", cs)).toEqual({
         text: "Please fix\n\nall of these",
         comments: noIds(cs),
      });
   });

   it("round-trips plan and artifact quotes with labels, mixed with other kinds", () => {
      const comments = [
         diff(),
         quote("chat", "c"),
         from("plan", "step 1", "split it", "Plan v2"),
         from("plan", "step 2", "", "Plan v2"),
         from("plan", "step 3", "other", "Plan v3"),
         from("plan", "no label", "x"),
         from("artifact", "a table", "why?", "Upgrade guide"),
         from("artifact", "bare", "y"),
         quote("side", "s", true),
      ];
      expect(withReviewComments("go", comments)).toContain(
         "Comments on the plan (Plan v2):\n\n> step 1\n\nsplit it",
      );
      expect(withReviewComments("go", comments)).toContain('Comments on artifact "Upgrade guide":');
      const r = roundTrip("go", comments);
      expect(r.text).toBe("go");
      // Sections are grouped by source and label, so compare as sets.
      expect(r.comments).toHaveLength(comments.length);
      for (const c of noIds(comments)) expect(r.comments).toContainEqual(c);
   });

   it("round-trips code with backtick fences inside", () => {
      const cs = [diff({ code: "const s = `x`;\n```\nnested\n```", text: "Use `y` here" })];
      expect(roundTrip("", cs)).toEqual({ text: "", comments: noIds(cs) });
   });

   it("round-trips multi-line and nested quotes", () => {
      const cs = [
         quote("> already quoted\nsecond\n\n  indented", "ok"),
         quote("next", "and `code`"),
      ];
      expect(roundTrip("go", cs)).toEqual({ text: "go", comments: noIds(cs) });
   });

   it("leaves other text untouched", () => {
      for (const t of [
         "Just a prompt",
         "Fix it\n\nReview comments:\n\nsrc/a.ts:1 (new)\n```\nx\n```\nhm",
         "Review comments: are great",
         "Comments on the conversation:\n\nnot a quote",
      ])
         expect(parseReviewComments(t)).toEqual({ comments: [], text: t });
   });
});
