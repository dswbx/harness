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

test("the newest request answers, and the older one after it is gone", () => {
   const a = { allow: vi.fn() };
   const b = { allow: vi.fn() };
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

test("other keys do nothing; a rebinding moves it", () => {
   const a = { allow: vi.fn() };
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
