// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
   canon,
   isShortcutEvent,
   parseShortcutSettings,
   saveShortcut,
   setShortcutBindings,
   shortcutBinding,
   shortcutChanged,
   shortcutKeys,
   shortcutUsing,
} from "./store";

const key = (code: string, mods: Partial<KeyboardEventInit> = {}, target?: Element | null) =>
   ({
      code,
      key: "",
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      target: target ?? null,
      ...mods,
   }) as unknown as KeyboardEvent;

afterEach(() => {
   setShortcutBindings({});
   document.body.innerHTML = "";
});

describe("shortcut store", () => {
   it("matches the default binding by key code, no extra modifier", () => {
      expect(isShortcutEvent(key("KeyB"), "toggleSidebar")).toBe(true);
      expect(isShortcutEvent(key("Comma"), "settings")).toBe(true);
      expect(isShortcutEvent(key("KeyB", { shiftKey: true }), "toggleSidebar")).toBe(false);
      expect(isShortcutEvent(key("KeyB", { metaKey: false }), "toggleSidebar")).toBe(false);
      expect(isShortcutEvent(key("KeyB", { shiftKey: true }), "newSideThread")).toBe(true);
      expect(isShortcutEvent(key("Escape"), "stopTurn")).toBe(true);
      expect(isShortcutEvent(key("Tab", { metaKey: false, ctrlKey: true }), "nextSession")).toBe(
         true,
      );
   });

   it("follows the user's binding; null takes the key away; unset entries never match", () => {
      setShortcutBindings({ toggleSidebar: "CmdOrCtrl+Backslash", commandPalette: null });
      expect(isShortcutEvent(key("KeyB"), "toggleSidebar")).toBe(false);
      expect(isShortcutEvent(key("Backslash"), "toggleSidebar")).toBe(true);
      expect(isShortcutEvent(key("KeyK"), "commandPalette")).toBe(false);
      expect(shortcutKeys("commandPalette")).toEqual([]);
      expect(shortcutBinding("archiveSession")).toBeNull();
      expect(isShortcutEvent(key("KeyA"), "archiveSession")).toBe(false);
      expect(shortcutChanged("toggleSidebar")).toBe(true);
      expect(shortcutChanged("settings")).toBe(false);
   });

   it("leaves ⌘B to a focused rich-text editor and every key to a recording recorder", () => {
      document.body.innerHTML =
         '<div data-lexical-editor="true" contenteditable="true"><span id="t">Hi</span></div><button id="r" data-recording-shortcut></button><input id="i">';
      const t = document.getElementById("t");
      expect(isShortcutEvent(key("KeyB", {}, t), "toggleSidebar")).toBe(false);
      expect(isShortcutEvent(key("KeyN", {}, t), "newSession")).toBe(true);
      expect(isShortcutEvent(key("KeyB", {}, document.getElementById("i")), "toggleSidebar")).toBe(
         true,
      );
      expect(isShortcutEvent(key("KeyN", {}, document.getElementById("r")), "newSession")).toBe(
         false,
      );
   });

   it("spells a hotkey one way and finds who uses it", () => {
      expect(canon("cmd+shift+KeyB")).toBe(canon("Shift+CmdOrCtrl+B"));
      expect(shortcutUsing("CmdOrCtrl+J")).toBe("toggleTerminal");
      expect(shortcutUsing("CmdOrCtrl+J", "toggleTerminal")).toBeNull();
   });

   it("reads old or odd files without failing; unknown ids are kept", () => {
      expect(parseShortcutSettings(null)).toEqual({});
      expect(parseShortcutSettings({ bindings: "x" })).toEqual({});
      expect(
         parseShortcutSettings({ bindings: { toggleSidebar: "CmdOrCtrl+B", gone: null, bad: 3 } }),
      ).toEqual({ toggleSidebar: "CmdOrCtrl+B", gone: null });
   });

   it("saves only changes, keeps unknown ids, and rolls back when saving fails", async () => {
      setShortcutBindings({ fromNewerBuild: "Ctrl+X" });
      const setAppSetting = vi.fn(async () => {});
      const client = { getAppSetting: async () => null, setAppSetting };
      await saveShortcut(client, "archiveSession", "CmdOrCtrl+Shift+A");
      expect(setAppSetting).toHaveBeenLastCalledWith("shortcuts", {
         bindings: { fromNewerBuild: "Ctrl+X", archiveSession: "CmdOrCtrl+Shift+A" },
      });
      await saveShortcut(client, "archiveSession", null);
      expect(setAppSetting).toHaveBeenLastCalledWith("shortcuts", {
         bindings: { fromNewerBuild: "Ctrl+X" },
      });
      setAppSetting.mockRejectedValueOnce(new Error("disk full"));
      await expect(saveShortcut(client, "settings", "CmdOrCtrl+Period")).rejects.toThrow();
      expect(shortcutBinding("settings")).toBe("CmdOrCtrl+Comma");
   });
});

describe("keyboard layouts and fixed keys", () => {
   it("matches letters by the key's label, not its place (AZERTY, Dvorak)", () => {
      // Dvorak: the key labelled B sits where QWERTY has N.
      expect(isShortcutEvent(key("KeyN", { key: "b" }), "toggleSidebar")).toBe(true);
      expect(isShortcutEvent(key("KeyN", { key: "b" }), "newSession")).toBe(false);
      // AZERTY: "," is on the M key.
      expect(isShortcutEvent(key("KeyM", { key: "," }), "settings")).toBe(true);
      expect(isShortcutEvent(key("KeyM", { key: "," }), "minimizeOverlay")).toBe(false);
      // ⌥ changes `key` on macOS: the physical key counts then.
      setShortcutBindings({ archiveSession: "Alt+CmdOrCtrl+A" });
      expect(isShortcutEvent(key("KeyA", { altKey: true, key: "å" }), "archiveSession")).toBe(true);
   });

   it("counts the keys fixed entries take as used", () => {
      expect(shortcutUsing("CmdOrCtrl+3")).toBe("goToSession");
      expect(shortcutUsing("CmdOrCtrl+BracketLeft")).toBe("back");
   });
});

describe("canvas text keys", () => {
   it("match inside a rich-text editor, where app ⌘B is left to the editor", () => {
      document.body.innerHTML =
         '<div data-lexical-editor="true" contenteditable="true"><span id="t">Hi</span></div>';
      const t = document.getElementById("t");
      expect(isShortcutEvent(key("KeyB", {}, t), "canvas.format.bold")).toBe(true);
      expect(isShortcutEvent(key("KeyB", {}, t), "toggleSidebar")).toBe(false);
      expect(isShortcutEvent(key("KeyX", { shiftKey: true }, t), "canvas.format.strike")).toBe(
         true,
      );
      expect(isShortcutEvent(key("Period", { shiftKey: true }, t), "canvas.format.sizeUp")).toBe(
         true,
      );
      expect(isShortcutEvent(key("Comma", { shiftKey: true }, t), "canvas.format.sizeDown")).toBe(
         true,
      );
      // Rebindable like any other.
      setShortcutBindings({ "canvas.format.bold": "CmdOrCtrl+Shift+B" });
      expect(isShortcutEvent(key("KeyB", {}, t), "canvas.format.bold")).toBe(false);
      expect(shortcutKeys("canvas.format.italic")).toEqual(["⌘", "I"]);
   });

   it("share only ⌘B, ⌘I, ⌘U with the app's keys; any other key conflicts both ways", () => {
      expect(shortcutUsing("CmdOrCtrl+B", "canvas.format.italic")).toBe("canvas.format.bold");
      expect(shortcutUsing("CmdOrCtrl+B", "canvas.format.underline")).toBe("canvas.format.bold");
      expect(shortcutUsing("CmdOrCtrl+B", "toggleSidebar")).toBeNull();
      expect(shortcutUsing("CmdOrCtrl+J", "canvas.format.bold")).toBe("toggleTerminal");
      expect(shortcutUsing("CmdOrCtrl+Shift+X", "toggleSidebar")).toBe("canvas.format.strike");
      expect(shortcutUsing(shortcutBinding("settings")!, "canvas.format.bold")).toBe("settings");
   });
});
