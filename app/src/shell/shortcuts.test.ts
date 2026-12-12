import { describe, expect, it } from "vitest";
import { shortcutLabel } from "./shortcuts";

describe("shortcutLabel", () => {
   it("shows the keys of a binding, or a fixed entry's first keys", () => {
      expect(shortcutLabel("toggleSidebar")).toBe("⌘B");
      expect(shortcutLabel("back")).toBe("⌥⌘←");
   });
   it("is empty for a command without a key", () =>
      expect(shortcutLabel("archiveSession")).toBe(""));
});
