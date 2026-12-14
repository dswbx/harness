import { describe, expect, it } from "vitest";
import type { CanvasDoc, CanvasElement, CommentElement } from "../doc/schema";
import { commentList, DEFAULT_COMMENTS, openCount, parseCommentsPrefs } from "./search";

// Made up.
const comment = (id: string, texts: string[], at: number, resolved = false): CommentElement => ({
   id,
   type: "comment",
   x: 0,
   y: 0,
   w: 24,
   h: 24,
   style: {},
   createdAt: at,
   createdBy: "user",
   anchor: { x: 0, y: 0 },
   messages: texts.map((text, i) => ({ id: `${id}-m${i}`, text, at: at + i })),
   resolved,
});
const rect: CanvasElement = {
   id: "r1",
   type: "rect",
   x: 0,
   y: 0,
   w: 100,
   h: 50,
   style: {},
   createdAt: 50,
   createdBy: "user",
   label: "Which tent",
};
const doc: CanvasDoc = {
   version: 1,
   elements: [
      comment("c1", ["Pick a lake", "The north one"], 10),
      rect,
      comment("c2", ["Bring the tent"], 20, true),
      comment("c3", ["Check the weather"], 30),
   ],
};
const ids = (cs: CommentElement[]) => cs.map((c) => c.id);

describe("commentList", () => {
   it("filters open, resolved or all; the last active first; no other elements", () => {
      expect(ids(commentList(doc, "open", ""))).toEqual(["c3", "c1"]);
      expect(ids(commentList(doc, "resolved", ""))).toEqual(["c2"]);
      expect(ids(commentList(doc, "all", ""))).toEqual(["c3", "c2", "c1"]);
   });

   it("searches every message's text, case-insensitive", () => {
      expect(ids(commentList(doc, "all", "  NORTH "))).toEqual(["c1"]);
      expect(ids(commentList(doc, "all", "tent"))).toEqual(["c2"]);
      expect(ids(commentList(doc, "open", "tent"))).toEqual([]);
   });

   it("a new reply or an edit makes a comment the last active", () => {
      const c1 = comment("c1", ["Pick a lake"], 10);
      const edited = { ...c1, messages: [{ ...c1.messages[0]!, edited: 99 }] };
      const d = { version: 1 as const, elements: [edited, comment("c3", ["Weather"], 30)] };
      expect(ids(commentList(d, "all", ""))).toEqual(["c1", "c3"]);
   });

   it("counts the open comments", () => {
      expect(openCount(doc)).toBe(2);
   });
});

describe("parseCommentsPrefs", () => {
   it("reads its own format; bad or missing data is the default", () => {
      expect(parseCommentsPrefs('{"open":true,"filter":"resolved"}')).toEqual({
         open: true,
         filter: "resolved",
      });
      expect(parseCommentsPrefs('{"open":true,"filter":"chats"}')).toEqual(DEFAULT_COMMENTS);
      expect(parseCommentsPrefs("nope")).toEqual(DEFAULT_COMMENTS);
      expect(parseCommentsPrefs(null)).toEqual(DEFAULT_COMMENTS);
   });
});
