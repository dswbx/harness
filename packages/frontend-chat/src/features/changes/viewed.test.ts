import type { FilePatch } from "@harness/frontend-kit/changes";
import { describe, expect, it } from "vitest";
import { fingerprint, isViewed, parseViewed, setViewed } from "./viewed";

const file = (path: string, text: string): FilePatch => ({
   path,
   oldPath: path,
   newPath: path,
   status: "M",
   text,
   additions: 1,
   deletions: 0,
});

describe("viewed files", () => {
   it("a marked file is viewed until its diff changes", () => {
      const a = file("src/a.ts", "diff --git a/src/a.ts b/src/a.ts\n+one\n");
      const v = setViewed({}, a, true);
      expect(isViewed(v, a)).toBe(true);
      expect(isViewed(v, file("src/a.ts", "diff --git a/src/a.ts b/src/a.ts\n+two\n"))).toBe(false);
      expect(isViewed(setViewed(v, a, false), a)).toBe(false);
   });
   it("fingerprints differ for different text", () => {
      expect(fingerprint("abc")).not.toBe(fingerprint("abd"));
      expect(fingerprint("abc")).toBe(fingerprint("abc"));
   });
   it("bad stored data reads as nothing viewed", () => {
      expect(parseViewed(null)).toEqual({});
      expect(parseViewed("not json")).toEqual({});
      expect(parseViewed("[1]")).toEqual({});
      expect(parseViewed('{"a.ts":"x","b.ts":3}')).toEqual({ "a.ts": "x" });
   });
});
