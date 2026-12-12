import { type ShortcutId, shortcutKeys } from "@harness/api";

/**
 * Display form for one line, e.g. "⌘B" (the ⌘K list). The keys come from the user's bindings
 * (`@harness/api` shortcuts store); Back/Forward are also the app menu's accelerators
 * (crates/harness-tauri/src/menu.rs), so they stay fixed.
 */
export const shortcutLabel = (id: ShortcutId) => shortcutKeys(id).join("");
