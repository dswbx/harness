import { describe, expect, it } from "vitest";
import { filterIcons } from "./IconPicker";
import { RECENT_MAX, withRecent } from "./recentIcons";

describe("icon picker", () => {
   const names = ["database", "database-backup", "server", "circle-check", "check"];
   it("filters by every word, in any case, and keeps all for an empty query", () => {
      expect(filterIcons(names, "")).toBe(names);
      expect(filterIcons(names, "DATA")).toEqual(["database", "database-backup"]);
      expect(filterIcons(names, "check circle")).toEqual(["circle-check"]);
      expect(filterIcons(names, "circle-check")).toEqual(["circle-check"]);
      expect(filterIcons(names, "zzz")).toEqual([]);
   });

   it("remembers the last icons first, without repeats, up to the limit", () => {
      expect(withRecent(["a", "b", "c"], "b")).toEqual(["b", "a", "c"]);
      const many = Array.from({ length: RECENT_MAX }, (_, i) => `i${i}`);
      const next = withRecent(many, "new");
      expect(next).toHaveLength(RECENT_MAX);
      expect(next[0]).toBe("new");
   });
});
