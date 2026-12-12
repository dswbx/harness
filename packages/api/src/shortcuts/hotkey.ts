/**
 * The Quick overlay's global shortcut: a `global-hotkey` string (`Alt+Space`, `CmdOrCtrl+Shift+K`),
 * shown as macOS keycaps and recorded from key presses.
 */

/** Marks the shortcut recorder while it records: app shortcuts leave its keys alone. */
export const RECORDING_ATTR = "data-recording-shortcut";

/** Modifier names in a hotkey string, by the symbol they show as. */
const MODIFIERS: Record<string, string> = {
   cmdorctrl: "⌘",
   commandorcontrol: "⌘",
   cmdorcontrol: "⌘",
   commandorctrl: "⌘",
   cmd: "⌘",
   command: "⌘",
   super: "⌘",
   meta: "⌘",
   ctrl: "⌃",
   control: "⌃",
   alt: "⌥",
   option: "⌥",
   shift: "⇧",
};

/** macOS order of modifiers. */
const MOD_ORDER = ["⌃", "⌥", "⇧", "⌘"];

const KEYS: Record<string, string> = {
   up: "↑",
   arrowup: "↑",
   down: "↓",
   arrowdown: "↓",
   left: "←",
   arrowleft: "←",
   right: "→",
   arrowright: "→",
   enter: "↵",
   return: "↵",
   backspace: "⌫",
   delete: "⌦",
   escape: "esc",
   esc: "esc",
   tab: "⇥",
   space: "Space",
   comma: ",",
   period: ".",
   slash: "/",
   semicolon: ";",
   quote: "'",
   bracketleft: "[",
   bracketright: "]",
   backslash: "\\",
   backquote: "`",
   minus: "-",
   equal: "=",
};

function keyLabel(key: string): string {
   const known = KEYS[key.toLowerCase()];
   if (known) return known;
   const m = /^(?:key([a-z])|digit(\d))$/i.exec(key);
   if (m) return (m[1] ?? m[2] ?? "").toUpperCase();
   return key.length === 1 ? key.toUpperCase() : key;
}

/** The keycaps of a hotkey string: modifiers in macOS order (⌃ ⌥ ⇧ ⌘), then the key. */
export function hotkeyKeys(hotkey: string): string[] {
   const mods: string[] = [];
   const keys: string[] = [];
   for (const raw of hotkey.split("+")) {
      const part = raw.trim();
      if (!part) continue;
      const mod = MODIFIERS[part.toLowerCase()];
      if (mod) {
         if (!mods.includes(mod)) mods.push(mod);
      } else keys.push(keyLabel(part));
   }
   mods.sort((a, b) => MOD_ORDER.indexOf(a) - MOD_ORDER.indexOf(b));
   return [...mods, ...keys];
}

/** Key codes that are modifiers (or act like them): pressing one alone records nothing yet. */
const MODIFIER_CODES = new Set([
   "MetaLeft",
   "MetaRight",
   "OSLeft",
   "OSRight",
   "ControlLeft",
   "ControlRight",
   "AltLeft",
   "AltRight",
   "ShiftLeft",
   "ShiftRight",
   "CapsLock",
   "Fn",
]);

/** Key codes `global-hotkey` does not parse (it fails with UnsupportedKey). */
const UNSUPPORTED = /^(Intl|Lang|ContextMenu|Help|Fn|Unidentified|Convert|NonConvert|KanaMode)/;

type KeyState = Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey"> &
   Partial<Pick<KeyboardEvent, "key">>;

/** Characters `key` gives, by the name a hotkey string uses for them. */
const CHAR_NAMES: Record<string, string> = {
   ",": "Comma",
   ".": "Period",
   "/": "Slash",
   ";": "Semicolon",
   "'": "Quote",
   "[": "BracketLeft",
   "]": "BracketRight",
   "\\": "Backslash",
   "`": "Backquote",
   "-": "Minus",
   "=": "Equal",
};

/**
 * The key's name by the keyboard layout (`key`): the key labelled B is "B" on any layout. Null when `key` says
 * nothing usable (⌥ changes it on macOS, a shifted symbol, a named key): then the physical `code` counts.
 */
function layoutKey(e: KeyState): string | null {
   const k = e.key;
   if (e.altKey || !k || k.length !== 1) return null;
   if (/^[a-z]$/i.test(k)) return k.toUpperCase();
   if (/^\d$/.test(k)) return k;
   return CHAR_NAMES[k] ?? null;
}

export type HotkeyRead =
   /** Only modifiers are down: `keys` are their symbols. */
   | { kind: "held"; keys: string[] }
   /** Escape alone: stop recording. */
   | { kind: "cancel" }
   /** A key without ⌘, ⌥ or ⌃ (⇧ alone is not enough; only F1–F24 may be alone). */
   | { kind: "needs-modifier" }
   /** A key `global-hotkey` cannot register (e.g. the § key, input-source keys). */
   | { kind: "unsupported" }
   /** A full hotkey string for `global-hotkey`. */
   | { kind: "hotkey"; value: string };

/**
 * Reads one key event. Uses `code` (the physical key, as `global-hotkey` does): ⌥ changes `key` on macOS.
 * `byLayout` (the app's own shortcuts): letters, digits and punctuation by `key`, so ⌘B is the key labelled B
 * on AZERTY or Dvorak too.
 */
export function readHotkey(e: KeyState, byLayout = false): HotkeyRead {
   const mods: [boolean, string, string][] = [
      [e.ctrlKey, "Ctrl", "⌃"],
      [e.altKey, "Alt", "⌥"],
      [e.shiftKey, "Shift", "⇧"],
      [e.metaKey, "CmdOrCtrl", "⌘"],
   ];
   const down = mods.filter(([on]) => on);
   if (MODIFIER_CODES.has(e.code) || !e.code)
      return { kind: "held", keys: down.map(([, , sym]) => sym) };
   if (down.length === 0 && e.code === "Escape") return { kind: "cancel" };
   if (UNSUPPORTED.test(e.code)) return { kind: "unsupported" };
   // ⇧ alone would take a capital letter (or ⇧Tab) away from every app.
   const strong = e.ctrlKey || e.altKey || e.metaKey;
   if (!strong && !/^F([1-9]|1\d|2[0-4])$/.test(e.code)) return { kind: "needs-modifier" };
   const m = /^(?:Key([A-Z])|Digit(\d))$/.exec(e.code);
   const key = (byLayout ? layoutKey(e) : null) ?? (m ? (m[1] ?? m[2] ?? "") : e.code);
   return { kind: "hotkey", value: [...down.map(([, name]) => name), key].join("+") };
}
