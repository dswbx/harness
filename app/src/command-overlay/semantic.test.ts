import { describe, expect, it } from "vitest";
import { defaultMode, groupDigits, megabytes, modesFor, semanticBusy, stepMode } from "./semantic";

describe("search modes", () => {
   it("full text only while semantic search is off or not known", () => {
      expect(modesFor(null)).toEqual(["words"]);
      expect(modesFor({ type: "Off" })).toEqual(["words"]);
      expect(modesFor({ type: "Embedding", done: 1, total: 2 })).toEqual(["words", "smart"]);
      expect(modesFor({ type: "Failed", error: "x" })).toEqual(["words", "smart"]);
   });

   it("opens in Smart when it is there", () => {
      expect(defaultMode(["words", "smart"])).toBe("smart");
      expect(defaultMode(["words"])).toBe("words");
   });

   it("steps forward and back round the list", () => {
      const modes = ["words", "smart"] as const;
      expect(stepMode(modes, "words", 1)).toBe("smart");
      expect(stepMode(modes, "smart", 1)).toBe("words");
      expect(stepMode(modes, "words", -1)).toBe("smart");
      expect(stepMode(["words"], "words", 1)).toBe("words");
   });
});

describe("semantic helpers", () => {
   it("busy while it downloads, loads or embeds", () => {
      expect(semanticBusy({ type: "Downloading", done: 1, total: 2 })).toBe(true);
      expect(semanticBusy({ type: "Loading" })).toBe(true);
      expect(semanticBusy({ type: "Embedding", done: 1, total: 2 })).toBe(true);
      expect(semanticBusy({ type: "Ready" })).toBe(false);
      expect(semanticBusy({ type: "Failed", error: "x" })).toBe(false);
      expect(semanticBusy(null)).toBe(false);
   });

   it("groups digits by three and rounds megabytes", () => {
      expect(groupDigits(8000)).toBe("8 000");
      expect(groupDigits(1240)).toBe("1 240");
      expect(groupDigits(12)).toBe("12");
      expect(megabytes(62_400_000)).toBe("62");
   });
});
