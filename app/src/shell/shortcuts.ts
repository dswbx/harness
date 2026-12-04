/**
 * The main window's fixed shortcuts, one key per entry. Tooltips, the ⌘K list and the key handler
 * all read from here, so a change shows up everywhere. Back/forward are also the app menu's
 * accelerators (crates/harness-tauri/src/menu.rs): change both together.
 */
export const SHORTCUTS = {
   newSession: ["⌘", "N"],
   settings: ["⌘", ","],
   toggleSidebar: ["⌘", "B"],
   back: ["⌥", "⌘", "←"],
   forward: ["⌥", "⌘", "→"],
} as const satisfies Record<string, readonly string[]>;

export type ShortcutId = keyof typeof SHORTCUTS;

/** Display form for one line, e.g. "⌘B". */
export const shortcutLabel = (id: ShortcutId) => SHORTCUTS[id].join("");

/** True when `e` is a plain ⌘+key shortcut (no other modifier) whose key is the entry's last key. */
export function isShortcut(e: KeyboardEvent, id: ShortcutId): boolean {
   const keys = SHORTCUTS[id];
   const mods = keys.slice(0, -1);
   if (mods.length !== 1 || mods[0] !== "⌘") return false;
   if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
   return e.key.toLowerCase() === keys[keys.length - 1].toLowerCase();
}
