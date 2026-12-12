import type { ShortcutId } from "@harness/api";
import { Bold, Italic, Strikethrough, Underline } from "lucide-react";
import type { Size } from "../doc/look";
import type { Mark } from "../doc/runs";

// What the format bar and the style panel's Text row share: the mark buttons and the pressed look.

/** The four marks as buttons: label, icon and the shortcut that toggles it in the editor. */
export const MARK_BUTTONS: { mark: Mark; label: string; id: ShortcutId; icon: typeof Bold }[] = [
   { mark: "bold", label: "Bold", id: "canvas.format.bold", icon: Bold },
   { mark: "italic", label: "Italic", id: "canvas.format.italic", icon: Italic },
   { mark: "underline", label: "Underline", id: "canvas.format.underline", icon: Underline },
   { mark: "strike", label: "Strikethrough", id: "canvas.format.strike", icon: Strikethrough },
];

/** What a size preset is called on a button: the letters, the name. */
export const SIZE_LABEL: Record<Size, { text: string; label: string }> = {
   s: { text: "S", label: "Small" },
   m: { text: "M", label: "Medium" },
   l: { text: "L", label: "Large" },
   xl: { text: "XL", label: "Extra large" },
};

/**
 * The pressed look by ARIA: a tooltip's trigger overwrites `data-state` on its item, so
 * `data-[state=on]` of the item never shows.
 */
export const PRESSED =
   "aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm dark:aria-pressed:bg-accent";
