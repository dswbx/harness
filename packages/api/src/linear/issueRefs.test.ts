import { describe, expect, it } from "vitest";
import { issueKeyRe } from "./issueGrammar";
import { findIssueRefs, isLinearUrl, issueKeyOfUrl } from "./issueRefs";

const keys = (text: string, prefixes: string[] = ["HAR"]) =>
   findIssueRefs(text, prefixes).map((r) => r.key);

describe("findIssueRefs", () => {
   it("finds Linear URLs without any prefix, with the workspace", () => {
      const url = "https://linear.app/harness/issue/HAR-42/release-v2026-12";
      const [r] = findIssueRefs(`see ${url} now`, []);
      expect(r).toEqual({
         start: 4,
         end: 4 + url.length,
         key: "HAR-42",
         url,
         workspace: "harness",
      });
      expect(keys("https://linear.app/harness/issue/har-7", [])).toEqual(["HAR-7"]);
      expect(keys("(https://linear.app/x/issue/OPS-1/)", [])).toEqual(["OPS-1"]);
      expect(keys("http://linear.app/x/issue/OPS-1.", [])).toEqual(["OPS-1"]);
   });

   it("a ?query or #fragment is part of the URL ref; trailing punctuation and brackets are not", () => {
      const ref = (text: string) => findIssueRefs(text, []).map((r) => [r.key, r.url]);
      const frag = "https://linear.app/harness/issue/HAR-1/slug#comment-1a2b";
      const query = "https://linear.app/harness/issue/HAR-1?noRedirect=1";
      expect(ref(`see ${frag} now`)).toEqual([["HAR-1", frag]]);
      expect(ref(`see ${query} now`)).toEqual([["HAR-1", query]]);
      expect(ref(`${frag}.`)).toEqual([["HAR-1", frag]]);
      expect(ref(`(${query})`)).toEqual([["HAR-1", query]]);
      expect(ref(`${query}?!`)).toEqual([["HAR-1", query]]);
      // A lone `?` or `#` is punctuation, not a tail.
      expect(ref("https://linear.app/harness/issue/HAR-1? yes")).toEqual([
         ["HAR-1", "https://linear.app/harness/issue/HAR-1"],
      ]);
      expect(issueKeyOfUrl(frag)).toBe("HAR-1");
      expect(issueKeyOfUrl(query)).toBe("HAR-1");
   });

   it("leaves other URLs as text", () => {
      expect(keys("https://linear.app/x/project/HAR-1", [])).toEqual([]);
      expect(keys("https://example.com/linear.app/x/issue/HAR-1", [])).toEqual([]);
      expect(keys("https://linear.app/x/issue/HAR-1x", [])).toEqual([]);
      expect(keys("a/https://linear.app/x/issue/HAR-1", [])).toEqual([]);
   });

   it("finds bare keys only for the given prefixes", () => {
      expect(keys("fix HAR-12 and OPS-3", ["HAR"])).toEqual(["HAR-12"]);
      expect(keys("fix HAR-12 and OPS-3", ["HAR", "OPS"])).toEqual(["HAR-12", "OPS-3"]);
      expect(keys("fix HAR-12", [])).toEqual([]);
   });

   it("keeps word boundaries", () => {
      expect(keys("XHAR-1")).toEqual([]);
      expect(keys("HAR-1x")).toEqual([]);
      expect(keys("(HAR-12)")).toEqual(["HAR-12"]);
      expect(keys("HAR-")).toEqual([]);
      expect(keys("har-1")).toEqual([]);
      expect(keys("HAR-0")).toEqual([]);
      expect(keys("HAR-1.5")).toEqual([]);
      expect(keys("HAR-1.")).toEqual(["HAR-1"]);
      expect(keys("a\nHAR-9, HAR-10!")).toEqual(["HAR-9", "HAR-10"]);
      expect(keys("a-HAR-1")).toEqual([]);
   });

   it("does not chip a key inside a URL, and does not overlap", () => {
      const text = "https://linear.app/harness/issue/HAR-42/x HAR-42";
      const refs = findIssueRefs(text, ["HAR"]);
      expect(refs.map((r) => [r.key, !!r.url])).toEqual([
         ["HAR-42", true],
         ["HAR-42", false],
      ]);
      expect(refs[0]!.end).toBeLessThanOrEqual(refs[1]!.start);
   });

   it("escapes and upper-cases prefixes", () => {
      expect(keys("A.B-1 AXB-1", ["a.b"])).toEqual([]);
      expect(keys("HAR-1", ["har"])).toEqual(["HAR-1"]);
      expect(issueKeyRe(["(", ""]).test("(-1")).toBe(false);
   });
});

describe("issueKeyOfUrl", () => {
   it("reads the key of a Linear issue URL", () => {
      expect(issueKeyOfUrl("https://linear.app/harness/issue/HAR-42/slug")).toBe("HAR-42");
      expect(issueKeyOfUrl("https://linear.app/harness/issue/har-42")).toBe("HAR-42");
      expect(issueKeyOfUrl("https://linear.app/harness/issue/HAR-42#c")).toBe("HAR-42");
      expect(issueKeyOfUrl("https://github.com/o/r/pull/1")).toBeNull();
      expect(issueKeyOfUrl("https://linear.app/harness/issue/HAR-42x")).toBeNull();
      expect(isLinearUrl("https://linear.app/harness/issue/HAR-42")).toBe(true);
      expect(isLinearUrl("https://linear.app/harness")).toBe(false);
   });
});
