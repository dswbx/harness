import { describe, expect, it } from "vitest";
import { hasTextSelection, isFinderKey, isTyping, shortcutFor } from "./keys";

type Key = Parameters<typeof shortcutFor>[0];
const key = (k: string, o: Partial<Key> = {}): Key => ({
   key: k,
   code: o.code ?? "",
   metaKey: false,
   ctrlKey: false,
   shiftKey: false,
   altKey: false,
   target: document.body,
   ...o,
});

function el(html: string, pick = "*"): HTMLElement {
   const host = document.createElement("div");
   host.innerHTML = html;
   document.body.append(host);
   return host.querySelector(pick) as HTMLElement;
}

describe("isTyping", () => {
   it("is true in inputs, textareas and editable text, also inside it", () => {
      expect(isTyping(el("<input />", "input"))).toBe(true);
      expect(isTyping(el("<textarea></textarea>", "textarea"))).toBe(true);
      expect(isTyping(el('<div contenteditable="plaintext-only">x</div>', "div"))).toBe(true);
      expect(isTyping(el('<div contenteditable="true"><span>x</span></div>', "span"))).toBe(true);
      expect(isTyping(el('<div class="xterm"><textarea></textarea></div>', "textarea"))).toBe(true);
   });

   it("is false elsewhere", () => {
      expect(isTyping(document.body)).toBe(false);
      expect(isTyping(el("<button>b</button>", "button"))).toBe(false);
      expect(isTyping(el('<div contenteditable="false"><span>x</span></div>', "span"))).toBe(false);
      expect(isTyping(null)).toBe(false);
   });
});

describe("shortcutFor", () => {
   it("C is the side chat tool, L the line tool, N nothing", () => {
      expect(shortcutFor(key("c"), false)).toEqual({ kind: "tool", tool: "comment" });
      expect(shortcutFor(key("s"), false)).toEqual({ kind: "tool", tool: "area" });
      expect(shortcutFor(key("l"), false)).toEqual({ kind: "tool", tool: "line" });
      expect(shortcutFor(key("n"), false)).toBeNull();
      // ⌘C stays Copy.
      expect(shortcutFor(key("c", { metaKey: true }), false)).toEqual({ kind: "copy" });
      // ⌘X is Cut; X alone the task picker.
      expect(shortcutFor(key("x", { metaKey: true }), false)).toEqual({ kind: "cut" });
   });

   it("⇧⌘E exports, ⇧⌘C copies as an image; ⌘E and ⇧C stay free", () => {
      const k = (c: string, o: Partial<Key>) => key(c, { code: `Key${c.toUpperCase()}`, ...o });
      expect(shortcutFor(k("E", { metaKey: true, shiftKey: true }), false)).toEqual({
         kind: "exportImage",
      });
      expect(shortcutFor(k("C", { metaKey: true, shiftKey: true }), false)).toEqual({
         kind: "copyImage",
      });
      expect(shortcutFor(k("e", { metaKey: true }), false)).toBeNull();
      expect(shortcutFor(k("C", { shiftKey: true }), false)).toBeNull();
      // Not while editing or typing.
      expect(shortcutFor(k("E", { metaKey: true, shiftKey: true }), true)).toBeNull();
   });

   it("maps the board keys", () => {
      expect(shortcutFor(key("r"), false)).toEqual({ kind: "tool", tool: "rect" });
      expect(shortcutFor(key("V"), false)).toEqual({ kind: "tool", tool: "select" });
      expect(shortcutFor(key("b"), false)).toEqual({ kind: "tool", tool: "brace" });
      expect(shortcutFor(key("i"), false)).toEqual({ kind: "iconPicker" });
      expect(shortcutFor(key("x"), false)).toEqual({ kind: "taskPicker" });
      expect(shortcutFor(key("Backspace"), false)).toEqual({ kind: "delete" });
      expect(shortcutFor(key("z", { metaKey: true }), false)).toEqual({ kind: "undo" });
      expect(shortcutFor(key("z", { metaKey: true, shiftKey: true }), false)).toEqual({
         kind: "redo",
      });
      expect(shortcutFor(key("g", { metaKey: true }), false)).toEqual({ kind: "group" });
      expect(shortcutFor(key("G", { metaKey: true, shiftKey: true }), false)).toEqual({
         kind: "ungroup",
      });
      expect(shortcutFor(key("d", { metaKey: true }), false)).toEqual({ kind: "duplicate" });
      expect(shortcutFor(key("]"), false)).toEqual({ kind: "front" });
      expect(shortcutFor(key("["), false)).toEqual({ kind: "back" });
      expect(shortcutFor(key("!", { shiftKey: true, code: "Digit1" }), false)).toEqual({
         kind: "zoomFit",
      });
      expect(shortcutFor(key(")", { shiftKey: true, code: "Digit0" }), false)).toEqual({
         kind: "zoom100",
      });
      expect(shortcutFor(key("Escape"), false)).toEqual({ kind: "escape" });
      expect(shortcutFor(key("m"), false)).toEqual({ kind: "tool", tool: "note" });
      expect(shortcutFor(key("k"), false)).toEqual({ kind: "tool", tool: "terminal" });
      expect(shortcutFor(key("d"), false)).toEqual({ kind: "tool", tool: "diff" });
   });

   it("takes no key while the user types", () => {
      const input = el("<input />", "input");
      const text = el('<div contenteditable="plaintext-only">x</div>', "div");
      for (const target of [input, text]) {
         for (const k of [
            key("r", { target }),
            key("Backspace", { target }),
            key("z", { metaKey: true, target }),
            key("a", { metaKey: true, target }),
            key("[", { target }),
            key("Escape", { target }),
         ])
            expect(shortcutFor(k, false)).toBeNull();
      }
   });

   it("in edit mode, only Escape and Cmd+Enter (both leave it)", () => {
      const target = el('<div contenteditable="plaintext-only">x</div>', "div");
      expect(shortcutFor(key("Escape", { target }), true)).toEqual({ kind: "escape" });
      expect(shortcutFor(key("Enter", { metaKey: true, target }), true)).toEqual({
         kind: "escape",
      });
      expect(shortcutFor(key("Enter", { target }), true)).toBeNull();
      expect(shortcutFor(key("z", { metaKey: true, target }), true)).toBeNull();
      expect(shortcutFor(key("Delete", { target }), true)).toBeNull();
   });

   it("in a terminal, only Cmd+Escape or Ctrl+Escape leave it", () => {
      expect(shortcutFor(key("Escape"), "terminal")).toBeNull();
      expect(shortcutFor(key("Escape", { metaKey: true }), "terminal")).toEqual({ kind: "escape" });
      expect(shortcutFor(key("Escape", { ctrlKey: true }), "terminal")).toEqual({ kind: "escape" });
      expect(shortcutFor(key("Enter", { metaKey: true }), "terminal")).toBeNull();
      expect(shortcutFor(key("r"), "terminal")).toBeNull();
   });

   it("leaves the host app's keys alone", () => {
      // Settings, back/forward, the Terminal, quit.
      for (const k of [",", "[", "]", "j", "q"])
         expect(shortcutFor(key(k, { metaKey: true }), false)).toBeNull();
      expect(shortcutFor(key("ArrowLeft", { metaKey: true, altKey: true }), false)).toBeNull();
      // Letters with Alt or Shift are not tool keys.
      expect(shortcutFor(key("r", { altKey: true }), false)).toBeNull();
      expect(shortcutFor(key("R", { shiftKey: true }), false)).toBeNull();
   });
});

describe("isFinderKey", () => {
   it("is Cmd+F or Ctrl+F, also while typing; not with Shift or Alt", () => {
      const target = el("<input />", "input");
      expect(isFinderKey(key("f", { code: "KeyF", metaKey: true }))).toBe(true);
      expect(isFinderKey(key("f", { code: "KeyF", ctrlKey: true, target }))).toBe(true);
      expect(isFinderKey(key("f", { code: "KeyF" }))).toBe(false);
      expect(isFinderKey(key("F", { code: "KeyF", metaKey: true, shiftKey: true }))).toBe(false);
      expect(isFinderKey(key("ƒ", { code: "KeyF", metaKey: true, altKey: true }))).toBe(false);
   });

   it("is not a board shortcut", () => {
      expect(shortcutFor(key("f", { code: "KeyF", metaKey: true }), false)).toBeNull();
   });
});

describe("hasTextSelection", () => {
   const sel = (isCollapsed: boolean, text: string) => ({ isCollapsed, toString: () => text });
   it("is true for selected text, false for none or whitespace", () => {
      expect(hasTextSelection(sel(false, "UTC+10:30"))).toBe(true);
      expect(hasTextSelection(sel(true, ""))).toBe(false);
      expect(hasTextSelection(sel(false, "  \n"))).toBe(false);
      expect(hasTextSelection(null)).toBe(false);
   });
});
