// Hold-to-talk (ADR 0044): while the key from `VoiceSettings.hold_key` is held, a prompt box records. One
// window listener for all prompt boxes; the focused box gets the key, else the main one (when focus is not in
// another field or a dialog). Not the app's shortcut system: it needs key up, too.

/** A parsed key: `code` as in `KeyboardEvent.code`, and the modifiers that must be held with it. */
export type HoldKey = { code: string; alt: boolean; ctrl: boolean; shift: boolean; meta: boolean };

const MODS: Record<string, keyof Omit<HoldKey, "code">> = {
   alt: "alt",
   option: "alt",
   ctrl: "ctrl",
   control: "ctrl",
   shift: "shift",
   super: "meta",
   cmd: "meta",
   command: "meta",
   meta: "meta",
   cmdorctrl: "meta",
   commandorcontrol: "meta",
   cmdorcontrol: "meta",
};

/** Codes of the modifier keys: held alone, they need no other modifier to match. */
const MOD_CODES = /^(Alt|Control|Shift|Meta)(Left|Right)$/;

/** `KeyboardEvent.code` names taken as they are. */
const CODES =
   /^(Key[A-Z]|Digit[0-9]|Numpad[0-9]|Space|Enter|Tab|Backquote|Minus|Equal|Bracket(Left|Right)|Backslash|Semicolon|Quote|Comma|Period|Slash|Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown|Insert|Delete|(Alt|Control|Shift|Meta)(Left|Right))$/;

function keyCode(k: string): string | null {
   if (/^[a-z]$/i.test(k)) return `Key${k.toUpperCase()}`;
   if (/^[0-9]$/.test(k)) return `Digit${k}`;
   if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(k)) return k.toUpperCase();
   return CODES.test(k) ? k : null;
}

/**
 * Parses a key in the `global-hotkey` format ("F5", "Alt+Space", "CmdOrCtrl+Shift+K", "AltRight").
 * Null when empty or not understood.
 */
export function parseHoldKey(s: string | null | undefined): HoldKey | null {
   if ((s ?? "").trim().endsWith("+")) return null;
   const parts = (s ?? "")
      .split("+")
      .map((p) => p.trim())
      .filter(Boolean);
   const last = parts.pop();
   if (!last) return null;
   const k: HoldKey = { code: "", alt: false, ctrl: false, shift: false, meta: false };
   for (const p of parts) {
      const m = MODS[p.toLowerCase()];
      if (!m) return null;
      k[m] = true;
   }
   const code = keyCode(last);
   if (!code) return null;
   k.code = code;
   return k;
}

type KeyLike = Pick<KeyboardEvent, "code" | "altKey" | "ctrlKey" | "shiftKey" | "metaKey">;

/** Whether `e` is the hold key going down (with exactly its modifiers). */
export function matchesHoldKey(k: HoldKey, e: KeyLike): boolean {
   if (e.code !== k.code) return false;
   if (MOD_CODES.test(k.code)) return true;
   return (
      e.altKey === k.alt && e.ctrlKey === k.ctrl && e.shiftKey === k.shift && e.metaKey === k.meta
   );
}

const SYMBOLS: Record<string, string> = { alt: "⌥", ctrl: "⌃", shift: "⇧", meta: "⌘" };

/** The key as tooltip chips: `["⌥", "Space"]`. */
export function holdKeyChips(k: HoldKey): string[] {
   const mods = (["ctrl", "alt", "shift", "meta"] as const)
      .filter((m) => k[m])
      .map((m) => SYMBOLS[m]!);
   const name = k.code.replace(/^Key/, "").replace(/^Digit/, "");
   return [...mods, name];
}

/** A prompt box that can take the hold key. */
export type HoldTarget = {
   /** Its root element: it gets the key while focus is inside. */
   el: () => HTMLElement | null;
   /** The window's main prompt box: it gets the key when no box has focus. */
   main: boolean;
   key: () => HoldKey | null;
   down: () => void;
   up: () => void;
};

const targets: HoldTarget[] = [];
let held: { target: HoldTarget; key: HoldKey; code: string } | null = null;

const editable = (el: Element) =>
   el instanceof HTMLInputElement ||
   el instanceof HTMLTextAreaElement ||
   el instanceof HTMLSelectElement ||
   (el instanceof HTMLElement && el.isContentEditable);

/** The box that gets a key now: the focused one, else the last main one when focus is free. */
export function pickTarget(list: readonly HoldTarget[], active: Element | null): HoldTarget | null {
   const focused = active && list.find((t) => t.el()?.contains(active));
   if (focused) return focused;
   if (active && active !== document.body) {
      if (editable(active) || active.closest('[role="dialog"],[role="menu"],[role="listbox"]'))
         return null;
   }
   for (let i = list.length - 1; i >= 0; i--) if (list[i]?.main) return list[i] ?? null;
   return null;
}

function onDown(e: KeyboardEvent) {
   if (e.repeat) {
      if (held && e.code === held.code) e.preventDefault();
      return;
   }
   if (held) return;
   const t = pickTarget(targets, document.activeElement);
   const k = t?.key();
   if (!t || !k || !matchesHoldKey(k, e)) return;
   e.preventDefault();
   e.stopPropagation();
   held = { target: t, key: k, code: e.code };
   t.down();
}

function release() {
   const h = held;
   held = null;
   h?.target.up();
}

/**
 * Whether `e` lets go of the held key: its own key up, or any key up while a modifier it needs is no longer
 * down. With Cmd held, macOS sends no key up for the other key, only for Cmd.
 */
function letGo(h: NonNullable<typeof held>, e: KeyLike): boolean {
   if (e.code === h.code) return true;
   const k = h.key;
   return (
      (k.alt && !e.altKey) ||
      (k.ctrl && !e.ctrlKey) ||
      (k.shift && !e.shiftKey) ||
      (k.meta && !e.metaKey)
   );
}

function onUp(e: KeyboardEvent) {
   if (!held || !letGo(held, e)) return;
   e.preventDefault();
   release();
}

/** Adds a prompt box; returns the function that removes it. */
export function registerHoldTarget(t: HoldTarget): () => void {
   if (targets.length === 0) {
      window.addEventListener("keydown", onDown, true);
      window.addEventListener("keyup", onUp, true);
      window.addEventListener("blur", release);
   }
   targets.push(t);
   return () => {
      const i = targets.indexOf(t);
      if (i >= 0) targets.splice(i, 1);
      // A box that goes away while its key is held stops its recording.
      if (held?.target === t) release();
      if (targets.length === 0) {
         window.removeEventListener("keydown", onDown, true);
         window.removeEventListener("keyup", onUp, true);
         window.removeEventListener("blur", release);
      }
   };
}
