import { useSyncExternalStore } from "react";
import { SHORTCUT_IDS, type ShortcutId, shortcutDef } from "./catalog";
import { hotkeyKeys, RECORDING_ATTR, readHotkey } from "./hotkey";

/**
 * The user's shortcut bindings: the catalog's defaults, with what `shortcuts.json` changes. One store per
 * window (module state), loaded from the core by `watchShortcuts`; key handlers read it when a key comes.
 */

/** `shortcuts.json`: only the bindings the user changed. A null binding: the user took the key away. */
export type ShortcutSettings = { bindings?: Record<string, string | null> };

type SettingsClient = {
   getAppSetting(key: "shortcuts"): Promise<unknown>;
   setAppSetting(key: "shortcuts", value: unknown): Promise<void>;
};

/** What the file holds, kept whole: ids this build does not know stay in the file. */
let stored: Record<string, string | null> = {};
let version = 0;
const listeners = new Set<() => void>();

function notify() {
   version++;
   for (const l of listeners) l();
}

/** The bindings of a stored `shortcuts` setting; anything not understood reads as no change. */
export function parseShortcutSettings(raw: unknown): Record<string, string | null> {
   const b = (raw as ShortcutSettings | null)?.bindings;
   if (!b || typeof b !== "object") return {};
   const out: Record<string, string | null> = {};
   for (const [k, v] of Object.entries(b)) if (v === null || typeof v === "string") out[k] = v;
   return out;
}

/** Sets the stored bindings (tests; `watchShortcuts` and `saveShortcut` call it). */
export function setShortcutBindings(b: Record<string, string | null>) {
   stored = { ...b };
   notify();
}

/** The binding of `id` now: the user's, else the default. Null: no key. */
export function shortcutBinding(id: ShortcutId): string | null {
   return Object.hasOwn(stored, id) ? (stored[id] ?? null) : shortcutDef(id).default;
}

/** Whether the user changed `id` from its default. */
export const shortcutChanged = (id: ShortcutId) =>
   Object.hasOwn(stored, id) && canon(stored[id] ?? null) !== canon(shortcutDef(id).default);

/** The key chips of `id` now, e.g. `["⇧", "⌘", "B"]`; empty with no key. */
export function shortcutKeys(id: ShortcutId): string[] {
   const fixed = shortcutDef(id).fixed;
   if (fixed) return fixed[0] ?? [];
   const b = shortcutBinding(id);
   return b ? hotkeyKeys(b) : [];
}

const MOD_NAMES: Record<string, "Ctrl" | "Alt" | "Shift" | "CmdOrCtrl"> = {
   ctrl: "Ctrl",
   control: "Ctrl",
   alt: "Alt",
   option: "Alt",
   shift: "Shift",
   cmdorctrl: "CmdOrCtrl",
   commandorcontrol: "CmdOrCtrl",
   cmdorcontrol: "CmdOrCtrl",
   commandorctrl: "CmdOrCtrl",
   cmd: "CmdOrCtrl",
   command: "CmdOrCtrl",
   super: "CmdOrCtrl",
   meta: "CmdOrCtrl",
};
const MOD_ORDER = ["Ctrl", "Alt", "Shift", "CmdOrCtrl"];

/** One spelling per hotkey (`cmd+shift+keyb` → `Shift+CmdOrCtrl+b`), to compare two. */
export function canon(hotkey: string | null): string {
   if (!hotkey) return "";
   const mods = new Set<string>();
   let key = "";
   for (const raw of hotkey.split("+")) {
      const p = raw.trim();
      if (!p) continue;
      const m = MOD_NAMES[p.toLowerCase()];
      if (m) mods.add(m);
      else key = p.replace(/^Key([A-Z])$/i, "$1").replace(/^Digit(\d)$/i, "$1");
   }
   return [...MOD_ORDER.filter((m) => mods.has(m)), key.toLowerCase()].join("+");
}

/**
 * The id that has `hotkey` now, other than `except`: its binding, or a fixed entry's key (`takes`).
 * A canvas text key and an app key may share only ⌘B, ⌘I, ⌘U (inside the canvas text editor the
 * canvas key runs, elsewhere the app's); any other shared key breaks one of them.
 */
export function shortcutUsing(hotkey: string, except?: ShortcutId): ShortcutId | null {
   const c = canon(hotkey);
   const scope = except ? shortcutDef(except).group === "canvas" : null;
   return (
      SHORTCUT_IDS.find(
         (id) =>
            id !== except &&
            (scope === null ||
               !RICH_TEXT_KEYS.has(c) ||
               (shortcutDef(id).group === "canvas") === scope) &&
            (canon(shortcutBinding(id)) === c ||
               (shortcutDef(id).takes ?? []).some((t) => canon(t) === c)),
      ) ?? null
   );
}

/** Text a focused rich-text editor keeps for itself (bold, italic, underline). */
const RICH_TEXT_KEYS = new Set(["CmdOrCtrl+b", "CmdOrCtrl+i", "CmdOrCtrl+u"]);
/** An editable rich-text editor (Lexical: the prompt box, notes). */
const RICH_TEXT = '[data-lexical-editor="true"][contenteditable="true"]';

type KeyEv = Pick<
   KeyboardEvent,
   "code" | "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "target"
>;

/**
 * Whether `e` is the key of `id` now. Never while a shortcut recorder records, and never ⌘B, ⌘I or ⌘U in a
 * rich-text editor (they format text there), except a canvas text key.
 */
export function isShortcutEvent(e: KeyEv, id: ShortcutId): boolean {
   const b = shortcutBinding(id);
   if (!b) return false;
   const t = e.target as Element | null;
   if (t?.closest?.(`[${RECORDING_ATTR}]`)) return false;
   const read = readHotkey(e, true);
   if (read.kind !== "hotkey") return false;
   const c = canon(read.value);
   if (c !== canon(b)) return false;
   // The canvas text editor is itself a rich-text editor: its own keys count there.
   if (shortcutDef(id).group === "canvas") return true;
   return !(RICH_TEXT_KEYS.has(c) && t?.closest?.(RICH_TEXT));
}

/** Saves `id`'s binding (null: no key); the default drops the change. Others keep theirs. */
export async function saveShortcut(
   client: SettingsClient,
   id: ShortcutId,
   hotkey: string | null,
): Promise<void> {
   const before = stored;
   const next = { ...stored };
   if (canon(hotkey) === canon(shortcutDef(id).default)) delete next[id];
   else next[id] = hotkey;
   setShortcutBindings(next);
   try {
      await client.setAppSetting("shortcuts", { bindings: next } satisfies ShortcutSettings);
   } catch (e) {
      setShortcutBindings(before);
      throw e;
   }
}

/** Reads the bindings now and each time the window gets focus (another window may have changed them). */
export function watchShortcuts(client: SettingsClient): () => void {
   let live = true;
   const read = () =>
      client.getAppSetting("shortcuts").then(
         (raw) => live && setShortcutBindings(parseShortcutSettings(raw)),
         () => {},
      );
   read();
   window.addEventListener("focus", read);
   return () => {
      live = false;
      window.removeEventListener("focus", read);
   };
}

const subscribe = (l: () => void) => {
   listeners.add(l);
   return () => listeners.delete(l);
};

/** Re-renders when any binding changes; returns a number that changes with them. */
export const useShortcutsVersion = () => useSyncExternalStore(subscribe, () => version);

/** The key chips of `id`, updated when the user changes it. */
export function useShortcutKeys(id: ShortcutId): string[] {
   useShortcutsVersion();
   return shortcutKeys(id);
}
