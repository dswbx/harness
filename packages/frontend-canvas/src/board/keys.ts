import type { Tool } from "./uiState";

// The board's keyboard shortcuts, as in the spike. Kept apart from the board so the rules can be
// tested: no shortcut fires while the user types (an input, a textarea or editable text), and none
// takes a key the host app uses (Cmd+, Cmd+[ Cmd+] Cmd+J Cmd+Q). Cmd+F opens the Finder.

export const TOOL_KEYS: Record<string, Tool> = {
   v: "select",
   h: "hand",
   r: "rect",
   o: "ellipse",
   t: "text",
   a: "arrow",
   l: "line",
   // S: a side chat (a click pins it to a point or element, a drag to an area).
   s: "area",
   // C: a comment, placed as a side chat is.
   c: "comment",
   b: "brace",
   f: "frame",
   // Place tools: a click or drag places one; the same key again (or Enter) puts it in the middle of the view.
   m: "note",
   k: "terminal",
   d: "diff",
};

export type Shortcut =
   | { kind: "tool"; tool: Tool }
   | { kind: "iconPicker" }
   | { kind: "taskPicker" }
   | {
        kind:
           | "delete"
           | "undo"
           | "redo"
           | "copy"
           | "cut"
           | "paste"
           | "duplicate"
           | "selectAll"
           | "group"
           | "ungroup"
           | "wrapFrame"
           | "front"
           | "back"
           | "edit"
           | "escape"
           | "zoomFit"
           | "zoom100"
           | "exportImage"
           | "copyImage";
     };

/** Whether the key goes to something the user types in (then the board takes no shortcut). */
export function isTyping(target: EventTarget | null): boolean {
   if (!target || typeof (target as HTMLElement).closest !== "function") return false;
   const el = target as HTMLElement;
   return (
      el.isContentEditable ||
      el.tagName === "INPUT" ||
      el.tagName === "TEXTAREA" ||
      el.tagName === "SELECT" ||
      !!el.closest("[contenteditable]:not([contenteditable='false']), .xterm")
   );
}

/** Whether the page has selected text (e.g. in the chat): then Copy copies that text, not board elements. */
export function hasTextSelection(sel: Pick<Selection, "isCollapsed" | "toString"> | null): boolean {
   return !!sel && !sel.isCollapsed && sel.toString().trim() !== "";
}

type KeyLike = Pick<
   KeyboardEvent,
   "key" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "target"
>;

/**
 * The board shortcut for a key, or null. `editing`: an element is in edit mode (only Escape and
 * Cmd+Enter leave it); "terminal": a terminal is in interact mode (only Cmd+Escape or Ctrl+Escape
 * leaves it, a plain Escape goes to the shell). Copy, cut and paste also come as clipboard events (the app menu sends those).
 */
export function shortcutFor(e: KeyLike, editing: boolean | "terminal"): Shortcut | null {
   const mod = e.metaKey || e.ctrlKey;
   if (editing === "terminal") return mod && e.key === "Escape" ? { kind: "escape" } : null;
   if (editing) return e.key === "Escape" || (mod && e.key === "Enter") ? { kind: "escape" } : null;
   if (isTyping(e.target)) return null;
   if (e.key === "Escape") return { kind: "escape" };
   const k = e.key.toLowerCase();
   if (mod) {
      // ⌘⌥F wraps the selection in a frame (by key code: Alt changes the letter).
      if (e.altKey) return e.code === "KeyF" && !e.shiftKey ? { kind: "wrapFrame" } : null;
      if (k === "z") return { kind: e.shiftKey ? "redo" : "undo" };
      if (k === "g") return { kind: e.shiftKey ? "ungroup" : "group" };
      // ⇧⌘E opens the image export, ⇧⌘C copies the selection as a PNG.
      if (e.shiftKey && e.code === "KeyE") return { kind: "exportImage" };
      if (e.shiftKey && e.code === "KeyC") return { kind: "copyImage" };
      if (e.shiftKey) return null;
      if (k === "y") return { kind: "redo" };
      if (k === "c") return { kind: "copy" };
      if (k === "x") return { kind: "cut" };
      if (k === "v") return { kind: "paste" };
      if (k === "d") return { kind: "duplicate" };
      if (k === "a") return { kind: "selectAll" };
      return null;
   }
   if (e.altKey) return null;
   if (e.shiftKey) {
      if (e.code === "Digit1") return { kind: "zoomFit" };
      if (e.code === "Digit0") return { kind: "zoom100" };
      return null;
   }
   if (e.key === "Delete" || e.key === "Backspace") return { kind: "delete" };
   if (e.key === "Enter") return { kind: "edit" };
   if (e.key === "]") return { kind: "front" };
   if (e.key === "[") return { kind: "back" };
   // I opens the icon picker; picking an icon arms the Icon tool.
   if (k === "i") return { kind: "iconPicker" };
   // X (a checked box) opens the task picker: picking a new or existing task arms the Task tool.
   if (k === "x") return { kind: "taskPicker" };
   const tool = TOOL_KEYS[k];
   return tool ? { kind: "tool", tool } : null;
}

/** ⌘F (Ctrl+F): opens the Finder, also while the user types (as ⌘J opens the Master Chat). */
export const isFinderKey = (e: KeyLike) =>
   (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.code === "KeyF";
