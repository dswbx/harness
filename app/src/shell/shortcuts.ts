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

/** Entries a focused rich-text editor keeps for itself: ⌘B makes text bold there. */
const RICH_TEXT_KEEPS: ReadonlySet<ShortcutId> = new Set(["toggleSidebar"]);
/** An editable rich-text editor (Lexical: the prompt box, notes). Inputs, plain text and the Terminal do nothing with ⌘B. */
const RICH_TEXT = '[data-lexical-editor="true"][contenteditable="true"]';

/**
 * True when `e` is a plain ⌘+key shortcut (no other modifier) whose key is the entry's last key,
 * and not one a focused rich-text editor keeps.
 */
export function isShortcut(e: KeyboardEvent, id: ShortcutId): boolean {
   const keys = SHORTCUTS[id];
   const mods = keys.slice(0, -1);
   if (mods.length !== 1 || mods[0] !== "⌘") return false;
   if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
   if (e.key.toLowerCase() !== keys[keys.length - 1].toLowerCase()) return false;
   return !(RICH_TEXT_KEEPS.has(id) && inRichText(e.target));
}

const inRichText = (t: EventTarget | null) => !!(t as Element | null)?.closest?.(RICH_TEXT);
