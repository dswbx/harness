import { describe, expect, it } from "vitest";
import { fuzzyFilter, fuzzyScore } from "./fuzzy";

describe("fuzzyScore", () => {
   it("matches a subsequence, any case, spaces ignored", () => {
      expect(fuzzyScore("nse", "New Session")).not.toBeNull();
      expect(fuzzyScore("NEW SES", "new session")).not.toBeNull();
      expect(fuzzyScore("", "anything")).toBe(0);
   });
   it("no match when a letter is missing or out of order", () => {
      expect(fuzzyScore("xyz", "New Session")).toBeNull();
      expect(fuzzyScore("sn", "New")).toBeNull();
   });
   it("no match for letters spread inside words", () => {
      expect(fuzzyScore("port", "Ping and pong greeting")).toBeNull();
      expect(fuzzyScore("port", "Agent apps port mapping")).not.toBeNull();
      expect(fuzzyScore("aapm", "Agent apps port mapping")).not.toBeNull();
   });
   it("a prefix and consecutive letters beat scattered ones", () => {
      const prefix = fuzzyScore("set", "Settings")!;
      const scattered = fuzzyScore("set", "Session test")!;
      expect(prefix).toBeGreaterThan(scattered);
   });
   it("word starts beat letters inside words", () => {
      expect(fuzzyScore("ts", "Toggle sidebar")!).toBeGreaterThan(fuzzyScore("ts", "Artists")!);
   });
});

describe("fuzzyFilter", () => {
   it("keeps matches, best first, and tells which field matched", () => {
      const items = [
         { t: "Back", k: ["previous"] },
         { t: "Settings", k: ["preferences"] },
         { t: "New Session", k: ["create"] },
      ];
      const r = fuzzyFilter(items, "se", (i) => [i.t, ...i.k]);
      expect(r.map((x) => x.item.t)).toEqual(["Settings", "New Session"]);
      expect(fuzzyFilter(items, "prev", (i) => [i.t, ...i.k])[0]).toEqual({
         item: items[0],
         field: 1,
      });
   });
   it("ties keep their order", () => {
      const r = fuzzyFilter(["ab", "ab"], "ab", (x) => [x]);
      expect(r).toHaveLength(2);
   });
});
