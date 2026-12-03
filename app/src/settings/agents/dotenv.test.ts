import { describe, expect, it } from "vitest";
import { looksSecret, parseDotenv } from "./dotenv";

describe("parseDotenv", () => {
   it("reads plain, exported, quoted and commented lines", () => {
      const text = [
         "# a comment",
         "",
         "PLAIN=one",
         "export EXPORTED=two",
         "SPACED = three  # trailing comment",
         "SINGLE='a # b \\n'",
         'DOUBLE="line\\nnext \\"q\\""',
         "EMPTY=",
         "URL=http://x.test/#frag",
      ].join("\n");
      expect(parseDotenv(text)).toEqual({
         vars: [
            { name: "PLAIN", value: "one" },
            { name: "EXPORTED", value: "two" },
            { name: "SPACED", value: "three" },
            { name: "SINGLE", value: "a # b \\n" },
            { name: "DOUBLE", value: 'line\nnext "q"' },
            { name: "EMPTY", value: "" },
            { name: "URL", value: "http://x.test/#frag" },
         ],
         bad: [],
      });
   });

   it("lists bad lines with their numbers and keeps the last of a repeated name", () => {
      const r = parseDotenv('A=1\nnot a var\n1BAD=x\nB="open\nA=2\nC="x" y');
      expect(r.vars).toEqual([{ name: "A", value: "2" }]);
      expect(r.bad.map((b) => b.line)).toEqual([2, 3, 4, 6]);
   });

   it("spots names that hold secrets", () => {
      expect(["API_KEY", "GITHUB_TOKEN", "DB_PASSWORD"].every(looksSecret)).toBe(true);
      expect(looksSecret("HTTPS_PROXY")).toBe(false);
   });
});
