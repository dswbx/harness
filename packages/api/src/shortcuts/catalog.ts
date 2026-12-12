/**
 * The keyboard shortcuts the user can see and change in Settings › Keyboard shortcuts. One entry per command;
 * its id is stored in `shortcuts.json` (the `shortcuts` app setting): never rename one. A binding is a
 * `global-hotkey` string as `readHotkey` writes it (`CmdOrCtrl+Shift+B`); null: no key.
 */

/** `canvas`: keys of the canvas text editor. They only count there, so they may share a key with an app shortcut (⌘B). */
export type ShortcutGroup = "app" | "session" | "canvas";

export type ShortcutDef = {
   label: string;
   hint?: string;
   group: ShortcutGroup;
   /** The key it ships with; null: none, the user may set one. */
   default: string | null;
   /** Shown but not changeable here (a menu accelerator, a key range). `keys` shows it. */
   fixed?: string[][];
   /** The hotkeys a fixed entry takes: no other shortcut may have them. */
   takes?: string[];
};

export const SHORTCUT_CATALOG = {
   minimizeOverlay: {
      label: "Minimize quick overlay",
      hint: "Switch the overlay between chat and mini",
      group: "app",
      default: "CmdOrCtrl+M",
   },
   commandPalette: {
      label: "Command palette",
      hint: "Search sessions, commands and files",
      group: "app",
      default: "CmdOrCtrl+K",
   },
   newSession: { label: "New session", group: "app", default: "CmdOrCtrl+N" },
   settings: { label: "Settings", group: "app", default: "CmdOrCtrl+Comma" },
   toggleSidebar: { label: "Toggle sidebar", group: "app", default: "CmdOrCtrl+B" },
   back: {
      label: "Back",
      group: "app",
      default: null,
      fixed: [
         ["⌥", "⌘", "←"],
         ["⌘", "["],
      ],
      takes: ["Alt+CmdOrCtrl+ArrowLeft", "CmdOrCtrl+BracketLeft"],
   },
   forward: {
      label: "Forward",
      group: "app",
      default: null,
      fixed: [
         ["⌥", "⌘", "→"],
         ["⌘", "]"],
      ],
      takes: ["Alt+CmdOrCtrl+ArrowRight", "CmdOrCtrl+BracketRight"],
   },
   nextSession: {
      label: "Next session",
      hint: "Down the sidebar list",
      group: "app",
      default: "Ctrl+Tab",
   },
   previousSession: {
      label: "Previous session",
      hint: "Up the sidebar list",
      group: "app",
      default: "Ctrl+Shift+Tab",
   },
   goToSession: {
      label: "Go to session 1–9",
      hint: "By position in the sidebar",
      group: "app",
      default: null,
      fixed: [["⌘", "1…9"]],
      takes: ["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => `CmdOrCtrl+${d}`),
   },
   focusPrompt: { label: "Focus prompt box", group: "session", default: "CmdOrCtrl+L" },
   stopTurn: {
      label: "Stop turn",
      hint: "Cancel what the Agent is doing",
      group: "session",
      default: "CmdOrCtrl+Escape",
   },
   allowPermission: {
      label: "Allow permission request",
      hint: "Once, for the request on screen",
      group: "session",
      default: "CmdOrCtrl+Shift+Enter",
   },
   toggleTerminal: { label: "Toggle Terminal", group: "session", default: "CmdOrCtrl+J" },
   newSideThread: {
      label: "New side thread",
      hint: '"By the way" question beside the chat',
      group: "session",
      default: "CmdOrCtrl+Shift+B",
   },
   archiveSession: { label: "Archive session", group: "session", default: null },
   deleteSession: {
      label: "Delete session",
      hint: "Asks to confirm first",
      group: "session",
      default: null,
   },
   "canvas.format.bold": { label: "Bold", group: "canvas", default: "CmdOrCtrl+B" },
   "canvas.format.italic": { label: "Italic", group: "canvas", default: "CmdOrCtrl+I" },
   "canvas.format.underline": { label: "Underline", group: "canvas", default: "CmdOrCtrl+U" },
   "canvas.format.strike": {
      label: "Strikethrough",
      group: "canvas",
      default: "CmdOrCtrl+Shift+X",
   },
   "canvas.format.sizeUp": {
      label: "Larger text",
      hint: "One size step",
      group: "canvas",
      default: "CmdOrCtrl+Shift+Period",
   },
   "canvas.format.sizeDown": {
      label: "Smaller text",
      hint: "One size step",
      group: "canvas",
      default: "CmdOrCtrl+Shift+Comma",
   },
} as const satisfies Record<string, ShortcutDef>;

export type ShortcutId = keyof typeof SHORTCUT_CATALOG;

export const SHORTCUT_IDS = Object.keys(SHORTCUT_CATALOG) as ShortcutId[];

/** The catalog entry of `id`, typed as a plain `ShortcutDef`. */
export const shortcutDef = (id: ShortcutId): ShortcutDef => SHORTCUT_CATALOG[id];
