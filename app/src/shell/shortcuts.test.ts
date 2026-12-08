// @vitest-environment happy-dom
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
   it("leaves ⌘B to a focused rich-text editor (bold); elsewhere it toggles the sidebar", () => {
      const at = (k: string, html: string) => {
         document.body.innerHTML = html;
         return { ...key(k), target: document.getElementById("t") } as KeyboardEvent;
      };
      const rich =
         '<div data-lexical-editor="true" contenteditable="true"><p><span id="t">Hi</span></p></div>';
      expect(isShortcut(at("b", rich), "toggleSidebar")).toBe(false);
      expect(isShortcut(at("n", rich), "newSession")).toBe(true);
      // Read-only, an input, plain-text editing (a canvas shape's text), a Terminal: ⌘B did nothing there.
      for (const html of [
         '<div data-lexical-editor="true" contenteditable="false"><span id="t">Hi</span></div>',
         '<input id="t">',
         '<textarea id="t"></textarea>',
         '<div contenteditable="plaintext-only" id="t">Hi</div>',
         '<div class="xterm"><textarea id="t"></textarea></div>',
      ])
         expect(isShortcut(at("b", html), "toggleSidebar")).toBe(true);
      document.body.innerHTML = "";
   });
   it("labels", () => expect(shortcutLabel("back")).toBe("⌥⌘←"));
});
