import { describe, expect, it } from "vitest";
import { isShortcut, shortcutLabel } from "./shortcuts";

const key = (k: string, mods: Partial<KeyboardEventInit> = {}) =>
   ({
      key: k,
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      ...mods,
   }) as KeyboardEvent;

describe("shortcuts", () => {
   it("matches ⌘ + key, any case, no other modifier", () => {
      expect(isShortcut(key("b"), "toggleSidebar")).toBe(true);
      expect(isShortcut(key("B"), "toggleSidebar")).toBe(true);
      expect(isShortcut(key(","), "settings")).toBe(true);
      expect(isShortcut(key("b", { shiftKey: true }), "toggleSidebar")).toBe(false);
      expect(isShortcut(key("b", { metaKey: false }), "toggleSidebar")).toBe(false);
      expect(isShortcut(key("n"), "toggleSidebar")).toBe(false);
   });
   it("never matches entries with other modifiers (the app menu owns those)", () => {
      expect(isShortcut(key("ArrowLeft", { altKey: true }), "back")).toBe(false);
   });
   it("labels", () => expect(shortcutLabel("back")).toBe("⌥⌘←"));
});
