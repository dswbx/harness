import { afterEach, describe, expect, it, vi } from "vitest";
import {
   type HoldTarget,
   holdKeyChips,
   matchesHoldKey,
   parseHoldKey,
   pickTarget,
   registerHoldTarget,
} from "./holdKey";

const key = (
   code: string,
   mods: Partial<Record<"alt" | "ctrl" | "shift" | "meta", boolean>> = {},
) => ({
   code,
   altKey: !!mods.alt,
   ctrlKey: !!mods.ctrl,
   shiftKey: !!mods.shift,
   metaKey: !!mods.meta,
});

describe("parseHoldKey", () => {
   it("reads the global-hotkey format", () => {
      expect(parseHoldKey("F5")).toEqual({
         code: "F5",
         alt: false,
         ctrl: false,
         shift: false,
         meta: false,
      });
      expect(parseHoldKey("Alt+Space")).toMatchObject({ code: "Space", alt: true });
      expect(parseHoldKey("CmdOrCtrl+Shift+k")).toMatchObject({
         code: "KeyK",
         meta: true,
         shift: true,
      });
      expect(parseHoldKey("Option+1")).toMatchObject({ code: "Digit1", alt: true });
      expect(parseHoldKey("AltRight")).toMatchObject({ code: "AltRight" });
   });

   it("is null for empty or unknown keys", () => {
      for (const s of [null, undefined, "", "  ", "Hyper+K", "Alt+", "+", "ä"])
         expect(parseHoldKey(s)).toBeNull();
   });
});

describe("matchesHoldKey", () => {
   it("needs exactly the modifiers, except for a modifier key held alone", () => {
      const k = parseHoldKey("Alt+Space")!;
      expect(matchesHoldKey(k, key("Space", { alt: true }))).toBe(true);
      expect(matchesHoldKey(k, key("Space"))).toBe(false);
      expect(matchesHoldKey(k, key("Space", { alt: true, shift: true }))).toBe(false);
      expect(matchesHoldKey(parseHoldKey("AltRight")!, key("AltRight", { alt: true }))).toBe(true);
   });

   it("shows as key chips", () => {
      expect(holdKeyChips(parseHoldKey("Alt+Space")!)).toEqual(["⌥", "Space"]);
      expect(holdKeyChips(parseHoldKey("CmdOrCtrl+Shift+K")!)).toEqual(["⇧", "⌘", "K"]);
   });
});

describe("hold targets", () => {
   const target = (el: HTMLElement | null, main: boolean, over: Partial<HoldTarget> = {}) => ({
      el: () => el,
      main,
      key: () => parseHoldKey("F5"),
      down: vi.fn(),
      up: vi.fn(),
      ...over,
   });
   afterEach(() => {
      document.body.innerHTML = "";
   });

   it("the focused box wins, else the main one while focus is free", () => {
      document.body.innerHTML = `<div id="a"><button id="ab"></button></div><div id="b"></div><input id="i" /><div role="dialog"><button id="d"></button></div>`;
      const a = target(document.getElementById("a"), false);
      const b = target(document.getElementById("b"), true);
      expect(pickTarget([a, b], document.getElementById("ab"))).toBe(a);
      expect(pickTarget([a, b], document.body)).toBe(b);
      expect(pickTarget([a, b], null)).toBe(b);
      expect(pickTarget([a, b], document.getElementById("i"))).toBeNull();
      expect(pickTarget([a, b], document.getElementById("d"))).toBeNull();
      expect(pickTarget([a], document.body)).toBeNull();
   });

   it("key down starts, key up stops, repeats and other keys are ignored", () => {
      document.body.innerHTML = `<div id="b"></div>`;
      const t = target(document.getElementById("b"), true);
      const off = registerHoldTarget(t);
      const fire = (type: string, init: KeyboardEventInit) =>
         window.dispatchEvent(
            new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }),
         );
      fire("keydown", { code: "F6" });
      fire("keydown", { code: "F5" });
      fire("keydown", { code: "F5", repeat: true });
      expect(t.down).toHaveBeenCalledOnce();
      fire("keyup", { code: "F6" });
      expect(t.up).not.toHaveBeenCalled();
      fire("keyup", { code: "F5" });
      expect(t.up).toHaveBeenCalledOnce();
      // Losing window focus while held lets go.
      fire("keydown", { code: "F5" });
      window.dispatchEvent(new Event("blur"));
      expect(t.up).toHaveBeenCalledTimes(2);
      off();
      fire("keydown", { code: "F5" });
      expect(t.down).toHaveBeenCalledTimes(2);
   });

   const fire = (type: string, init: KeyboardEventInit) =>
      window.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }));

   it("with Cmd: letting go of Cmd first stops (macOS sends no key up for the other key then)", () => {
      document.body.innerHTML = `<div id="b"></div>`;
      const t = target(document.getElementById("b"), true, { key: () => parseHoldKey("Cmd+K") });
      const off = registerHoldTarget(t);
      try {
         fire("keydown", { code: "MetaLeft", metaKey: true });
         fire("keydown", { code: "KeyK", metaKey: true });
         expect(t.down).toHaveBeenCalledOnce();
         // Another key up while Cmd is still down does not let go.
         fire("keyup", { code: "KeyJ", metaKey: true });
         expect(t.up).not.toHaveBeenCalled();
         fire("keyup", { code: "MetaLeft", metaKey: false });
         expect(t.up).toHaveBeenCalledOnce();
         // The late K up (if any) does nothing more.
         fire("keyup", { code: "KeyK" });
         expect(t.up).toHaveBeenCalledOnce();
      } finally {
         off();
      }
   });

   it("a box removed while its key is held stops its recording", () => {
      document.body.innerHTML = `<div id="b"></div>`;
      const t = target(document.getElementById("b"), true);
      const off = registerHoldTarget(t);
      fire("keydown", { code: "F5" });
      expect(t.down).toHaveBeenCalledOnce();
      off();
      expect(t.up).toHaveBeenCalledOnce();
      fire("keyup", { code: "F5" });
      expect(t.up).toHaveBeenCalledOnce();
   });
});
