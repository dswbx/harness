import { describe, expect, it } from "vitest";
import { hotkeyKeys, readHotkey } from "./hotkey";

const ev = (
   code: string,
   mods: Partial<Record<"ctrl" | "alt" | "shift" | "meta", boolean>> = {},
) => ({
   code,
   ctrlKey: !!mods.ctrl,
   altKey: !!mods.alt,
   shiftKey: !!mods.shift,
   metaKey: !!mods.meta,
});

describe("hotkeyKeys", () => {
   it("shows modifiers as macOS symbols in macOS order", () => {
      expect(hotkeyKeys("Alt+Space")).toEqual(["⌥", "Space"]);
      expect(hotkeyKeys("CmdOrCtrl+Shift+K")).toEqual(["⇧", "⌘", "K"]);
      expect(hotkeyKeys("Command+Control+Option+Shift+KeyA")).toEqual(["⌃", "⌥", "⇧", "⌘", "A"]);
   });

   it("maps key names to symbols", () => {
      expect(hotkeyKeys("Cmd+Digit1")).toEqual(["⌘", "1"]);
      expect(hotkeyKeys("Ctrl+ArrowUp")).toEqual(["⌃", "↑"]);
      expect(hotkeyKeys("Alt+Down")).toEqual(["⌥", "↓"]);
      expect(hotkeyKeys("Super+Comma")).toEqual(["⌘", ","]);
      expect(hotkeyKeys("Shift+Enter")).toEqual(["⇧", "↵"]);
      expect(hotkeyKeys("Alt+Backquote")).toEqual(["⌥", "`"]);
      expect(hotkeyKeys("F1")).toEqual(["F1"]);
      expect(hotkeyKeys("alt+k")).toEqual(["⌥", "K"]);
   });
});

describe("readHotkey", () => {
   it("round trips a recorded key to the stored string and back to keycaps", () => {
      const a = readHotkey(ev("Space", { alt: true }));
      expect(a).toEqual({ kind: "hotkey", value: "Alt+Space" });
      expect(a.kind === "hotkey" && hotkeyKeys(a.value)).toEqual(["⌥", "Space"]);
      const b = readHotkey(ev("KeyK", { shift: true, meta: true }));
      expect(b).toEqual({ kind: "hotkey", value: "Shift+CmdOrCtrl+K" });
      expect(b.kind === "hotkey" && hotkeyKeys(b.value)).toEqual(["⇧", "⌘", "K"]);
      expect(readHotkey(ev("Digit3", { ctrl: true }))).toEqual({ kind: "hotkey", value: "Ctrl+3" });
      expect(readHotkey(ev("ArrowUp", { meta: true }))).toEqual({
         kind: "hotkey",
         value: "CmdOrCtrl+ArrowUp",
      });
   });

   it("only modifiers down: held, with their symbols", () => {
      expect(readHotkey(ev("MetaLeft", { meta: true }))).toEqual({ kind: "held", keys: ["⌘"] });
      expect(readHotkey(ev("ShiftRight", { shift: true, alt: true }))).toEqual({
         kind: "held",
         keys: ["⌥", "⇧"],
      });
      expect(readHotkey(ev("AltLeft"))).toEqual({ kind: "held", keys: [] });
   });

   it("Escape alone cancels; with a modifier it is a hotkey", () => {
      expect(readHotkey(ev("Escape"))).toEqual({ kind: "cancel" });
      expect(readHotkey(ev("Escape", { meta: true }))).toEqual({
         kind: "hotkey",
         value: "CmdOrCtrl+Escape",
      });
   });

   it("a plain key needs a modifier, except F1–F24", () => {
      expect(readHotkey(ev("KeyA"))).toEqual({ kind: "needs-modifier" });
      expect(readHotkey(ev("Space"))).toEqual({ kind: "needs-modifier" });
      expect(readHotkey(ev("F5"))).toEqual({ kind: "hotkey", value: "F5" });
      expect(readHotkey(ev("F24"))).toEqual({ kind: "hotkey", value: "F24" });
   });

   it("⇧ alone is not enough (it would take capitals and ⇧Tab from every app)", () => {
      expect(readHotkey(ev("KeyA", { shift: true }))).toEqual({ kind: "needs-modifier" });
      expect(readHotkey(ev("Tab", { shift: true }))).toEqual({ kind: "needs-modifier" });
      expect(readHotkey(ev("KeyA", { shift: true, alt: true }))).toEqual({
         kind: "hotkey",
         value: "Alt+Shift+A",
      });
      expect(readHotkey(ev("F5", { shift: true }))).toEqual({ kind: "hotkey", value: "Shift+F5" });
   });

   it("keys global-hotkey cannot register are refused", () => {
      expect(readHotkey(ev("IntlBackslash", { meta: true }))).toEqual({ kind: "unsupported" });
      expect(readHotkey(ev("Lang1", { alt: true }))).toEqual({ kind: "unsupported" });
   });
});

describe("hotkeyKeys: older spellings a user may have typed", () => {
   it("reads aliases and any letter case", () => {
      expect(hotkeyKeys("CmdOrControl+K")).toEqual(["⌘", "K"]);
      expect(hotkeyKeys("CommandOrCtrl+K")).toEqual(["⌘", "K"]);
      expect(hotkeyKeys("cmd+keyk")).toEqual(["⌘", "K"]);
      expect(hotkeyKeys("option + space")).toEqual(["⌥", "Space"]);
      expect(hotkeyKeys("alt+digit1")).toEqual(["⌥", "1"]);
   });
});
