import { setShortcutBindings } from "@harness/api";
import { afterEach, describe, expect, test, vi } from "vitest";
import { pickKeyBox, registerKeyBox } from "./promptKeys";

const box = (main: boolean, running = false) => {
   const el = document.createElement("div");
   const input = document.createElement("input");
   el.append(input);
   document.body.append(el);
   const b = { el: () => el, main, running: () => running, stop: vi.fn(), focus: vi.fn() };
   return { b, input, el };
};
const key = (init: KeyboardEventInit) =>
   window.dispatchEvent(new KeyboardEvent("keydown", { cancelable: true, ...init }));

afterEach(() => {
   setShortcutBindings({});
   document.body.innerHTML = "";
});

describe("pickKeyBox", () => {
   test("the focused box, else the last main one, else none", () => {
      const a = box(true);
      const c = box(false);
      expect(pickKeyBox([a.b, c.b], c.input)).toBe(c.b);
      expect(pickKeyBox([a.b, c.b], document.body)).toBe(a.b);
      expect(pickKeyBox([c.b], null)).toBeNull();
   });
});

describe("keys", () => {
   test("stop acts only while running; focus goes to the main box", () => {
      const idle = box(true);
      const off = registerKeyBox(idle.b);
      key({ metaKey: true, code: "Escape", key: "Escape" });
      expect(idle.b.stop).not.toHaveBeenCalled();
      key({ metaKey: true, code: "KeyL", key: "l" });
      expect(idle.b.focus).toHaveBeenCalledTimes(1);
      off();
      const busy = box(true, true);
      const off2 = registerKeyBox(busy.b);
      key({ metaKey: true, code: "Escape", key: "Escape" });
      expect(busy.b.stop).toHaveBeenCalledTimes(1);
      off2();
   });

   test("a rebound key replaces the default; an unbound one does nothing", () => {
      const busy = box(true, true);
      const off = registerKeyBox(busy.b);
      setShortcutBindings({ stopTurn: "CmdOrCtrl+Period", focusPrompt: null });
      key({ metaKey: true, code: "Escape", key: "Escape" });
      key({ metaKey: true, code: "KeyL", key: "l" });
      expect(busy.b.stop).not.toHaveBeenCalled();
      expect(busy.b.focus).not.toHaveBeenCalled();
      key({ metaKey: true, code: "Period", key: "." });
      expect(busy.b.stop).toHaveBeenCalledTimes(1);
      off();
   });
});
