import { describe, expect, it } from "vitest";
import { parseInput, prefixOf } from "./parseInput";

describe("parseInput", () => {
   it("no prefix: everything, the text as typed (leading spaces dropped)", () => {
      expect(parseInput("  port map ")).toEqual({ scope: "all", query: "port map " });
      expect(parseInput("")).toEqual({ scope: "all", query: "" });
   });
   it("a prefix picks its scope; the query is the rest", () => {
      expect(parseInput(">new")).toEqual({ scope: "commands", query: "new" });
      expect(parseInput("@ apps")).toEqual({ scope: "sessions", query: "apps" });
      expect(parseInput("#files")).toEqual({ scope: "panels", query: "files" });
      expect(parseInput("/port ")).toEqual({ scope: "messages", query: "port " });
      expect(parseInput(">")).toEqual({ scope: "commands", query: "" });
   });
   it("a prefix only counts first", () => {
      expect(parseInput("a > b")).toEqual({ scope: "all", query: "a > b" });
   });
   it("prefixOf is the inverse", () => {
      expect(prefixOf("panels")).toBe("#");
      expect(prefixOf("all")).toBe("");
   });
});
