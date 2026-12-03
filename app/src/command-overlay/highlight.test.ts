import { describe, expect, it } from "vitest";
import { focusLine, segments, termRanges } from "./highlight";

describe("segments", () => {
   it("cuts at UTF-16 offsets, after an emoji", () => {
      // "🚀" is two UTF-16 units: "port" starts at 3.
      expect(segments("🚀 port 8787", [[3, 7]])).toEqual([
         { text: "🚀 ", mark: false },
         { text: "port", mark: true },
         { text: " 8787", mark: false },
      ]);
   });

   it("never splits a surrogate pair", () => {
      // A range that starts or ends inside the emoji widens to hold all of it.
      expect(segments("a🚀b", [[2, 3]])).toEqual([
         { text: "a", mark: false },
         { text: "🚀", mark: true },
         { text: "b", mark: false },
      ]);
   });

   it("sorts, merges and clamps ranges", () => {
      expect(
         segments("port mapping", [
            [5, 99],
            [0, 4],
            [2, 3],
            [-3, 1],
         ]),
      ).toEqual([
         { text: "port", mark: true },
         { text: " ", mark: false },
         { text: "mapping", mark: true },
      ]);
   });

   it("no ranges: the text as one plain part", () => {
      expect(segments("plain", [])).toEqual([{ text: "plain", mark: false }]);
      expect(segments("", [])).toEqual([{ text: "", mark: false }]);
   });
});

describe("termRanges", () => {
   it("finds every query word, any case", () => {
      expect(termRanges("Port and PORT", "port")).toEqual([
         [0, 4],
         [9, 13],
      ]);
      expect(termRanges("😀 port map", '"port map"')).toEqual([
         [3, 7],
         [8, 11],
      ]);
   });

   it("keeps offsets on the text when lowercasing changes its length", () => {
      // "İ".toLowerCase() is two UTF-16 units: offsets on the lowercased text would be one too far.
      const text = "İ port";
      expect(termRanges(text, "port")).toEqual([[2, 6]]);
      expect(text.slice(2, 6)).toBe("port");
   });

   it("treats regex characters in a word as plain text", () => {
      expect(termRanges("a.b (x) a+b", "a.b (x)")).toEqual([
         [0, 3],
         [4, 7],
      ]);
      expect(termRanges("axb", "a.b")).toEqual([]);
   });
});

describe("focusLine", () => {
   it("picks the matched line of a multi-line snippet, ranges moved to it", () => {
      const text = "$ bun run dev\nError: EADDRINUSE :::5173\n$ ";
      const start = text.indexOf("EADDRINUSE");
      expect(focusLine(text, [[start, start + 10]])).toEqual({
         text: "Error: EADDRINUSE :::5173",
         ranges: [[7, 17]],
      });
   });

   it("one line stays as it is", () => {
      expect(focusLine("port", [[0, 4]])).toEqual({ text: "port", ranges: [[0, 4]] });
   });
});
