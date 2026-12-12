import type { SessionSummary } from "@harness/api";
import { describe, expect, it } from "vitest";
import { visibleOrder } from "./SessionList";

const s = (id: string) => ({ id }) as SessionSummary;

describe("visibleOrder", () => {
   const groups = [
      { id: "folder:a", sessions: [s("a1"), s("a2")], hidden: [s("a3")] },
      { id: "folder:b", sessions: [s("b1")] },
   ];
   const subs = new Map([["a1", [s("a1-sub")]]]);

   it("lists open groups top to bottom with open Sub Sessions", () =>
      expect(visibleOrder(groups, subs, [], [], false)).toEqual(["a1", "a1-sub", "a2", "b1"]));

   it("skips collapsed groups and Sub Sessions, adds revealed hidden rows", () => {
      expect(visibleOrder(groups, subs, ["folder:b", "sub:a1"], ["folder:a"], false)).toEqual([
         "a1",
         "a2",
         "a3",
      ]);
      // A search shows Sub Sessions even when collapsed.
      expect(visibleOrder(groups, subs, ["sub:a1"], [], true)).toEqual([
         "a1",
         "a1-sub",
         "a2",
         "b1",
      ]);
   });
});
