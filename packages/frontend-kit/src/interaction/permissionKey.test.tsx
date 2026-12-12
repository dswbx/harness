import { setShortcutBindings } from "@harness/api";
import { afterEach, expect, test, vi } from "vitest";
import { registerAllowTarget } from "./permissionKey";

const enter = (init: KeyboardEventInit = {}) =>
   window.dispatchEvent(
      new KeyboardEvent("keydown", {
         metaKey: true,
         shiftKey: true,
         code: "Enter",
         key: "Enter",
         cancelable: true,
         ...init,
      }),
   );

afterEach(() => setShortcutBindings({}));

/** A card element shown on screen or not. */
const card =
   (shown = true) =>
   () =>
      ({ checkVisibility: () => shown }) as unknown as HTMLElement;

test("the newest request answers, and the older one after it is gone", () => {
   const a = { allow: vi.fn(), el: card() };
   const b = { allow: vi.fn(), el: card() };
   const offA = registerAllowTarget(a);
   const offB = registerAllowTarget(b);
   enter();
   expect(b.allow).toHaveBeenCalledTimes(1);
   expect(a.allow).not.toHaveBeenCalled();
   offB();
   enter();
   expect(a.allow).toHaveBeenCalledTimes(1);
   offA();
   enter();
   expect(a.allow).toHaveBeenCalledTimes(1);
});

test("a request in a hidden tab or panel is skipped", () => {
   const shown = { allow: vi.fn(), el: card() };
   const hidden = { allow: vi.fn(), el: card(false) };
   const offA = registerAllowTarget(shown);
   const offB = registerAllowTarget(hidden);
   enter();
   expect(hidden.allow).not.toHaveBeenCalled();
   expect(shown.allow).toHaveBeenCalledTimes(1);
   offA();
   enter();
   expect(hidden.allow).not.toHaveBeenCalled();
   offB();
});

test("other keys do nothing; a rebinding moves it", () => {
   const a = { allow: vi.fn(), el: card() };
   const off = registerAllowTarget(a);
   enter({ shiftKey: false });
   expect(a.allow).not.toHaveBeenCalled();
   setShortcutBindings({ allowPermission: "CmdOrCtrl+Period" });
   enter();
   expect(a.allow).not.toHaveBeenCalled();
   enter({ shiftKey: false, code: "Period", key: "." });
   expect(a.allow).toHaveBeenCalledTimes(1);
   off();
});
