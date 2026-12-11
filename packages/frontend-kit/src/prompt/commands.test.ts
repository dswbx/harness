import type { SlashCommand } from "@harness/api";
import { describe, expect, it } from "vitest";
import { btwQuestion, matchCommands, usedCommands, withSideThreadCommand } from "./commands";

const c = (name: string): SlashCommand => ({ name, description: "", hint: null }) as SlashCommand;
const cmds = ["review", "init", "compact", "pr-review", "reset", "release-notes"].map(c);

describe("matchCommands", () => {
   it("needs a leading slash and no whitespace", () => {
      expect(matchCommands(cmds, "re")).toEqual([]);
      expect(matchCommands(cmds, "/re view")).toEqual([]);
   });
   it("lists everything for a bare slash", () => {
      expect(matchCommands(cmds, "/")).toHaveLength(6);
   });
   it("puts prefix matches before substring matches", () => {
      expect(matchCommands(cmds, "/re").map((x) => x.name)).toEqual([
         "review",
         "reset",
         "release-notes",
         "pr-review",
      ]);
   });
   it("is case-insensitive and caps at 8", () => {
      expect(matchCommands(cmds, "/REV").map((x) => x.name)).toEqual(["review", "pr-review"]);
      expect(
         matchCommands(
            Array.from({ length: 20 }, (_, i) => c(`a${i}`)),
            "/a",
         ),
      ).toHaveLength(8);
   });
});

describe("usedCommands", () => {
   const names = (t: string) => usedCommands(cmds, t).map((x) => x.name);
   it("finds known commands anywhere, after the start or whitespace", () => {
      expect(names("/compact")).toEqual(["compact"]);
      expect(names("/review the auth change")).toEqual(["review"]);
      expect(names("/init\nmore")).toEqual(["init"]);
      expect(names("run /review")).toEqual(["review"]);
      expect(names(" /review")).toEqual(["review"]);
      expect(names("/init lite + /review")).toEqual(["review", "init"]);
   });
   it("ignores unknown names, partial names and paths", () => {
      expect(names("/comp")).toEqual([]);
      expect(names("/compactx")).toEqual([]);
      expect(names("/api/users is slow")).toEqual([]);
      expect(names("/review/x")).toEqual([]);
      expect(names("a/review")).toEqual([]);
   });
});

describe("/btw", () => {
   it("takes only the exact prefix with text after it", () => {
      expect(btwQuestion("/btw why is it slow?")).toBe("why is it slow?");
      expect(btwQuestion("  /btw line1\nline2 ")).toBe("line1\nline2");
      expect(btwQuestion("/btw")).toBeNull();
      expect(btwQuestion("/btw  ")).toBeNull();
      expect(btwQuestion("/btwx hi")).toBeNull();
      expect(btwQuestion("hello /btw hi")).toBeNull();
   });
   it("our command wins over the Agent's", () => {
      const list = withSideThreadCommand([c("review"), { ...c("btw"), description: "agent's" }]);
      expect(list.map((x) => x.name)).toEqual(["btw", "review"]);
      expect(list[0]!.description).not.toBe("agent's");
   });
});
