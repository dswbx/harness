import { isShortcutEvent } from "@harness/api";

// "Stop turn" and "Focus prompt box" (rebindable, shortcuts catalog). One window listener for all mounted
// prompt boxes: the focused box gets the key, else the window's main one.

/** A prompt box that can take the keys. */
export type KeyBox = {
   /** Its root element: it gets the key while focus is inside. */
   el: () => HTMLElement | null;
   /** The window's main prompt box: it gets the key when no box has focus. */
   main: boolean;
   /** Whether its Turn runs (the stop button shows). */
   running: () => boolean;
   stop: () => void;
   focus: () => void;
};

const boxes: KeyBox[] = [];

/** The box that gets a key: the focused one, else the last main one. */
export function pickKeyBox<T extends Pick<KeyBox, "el" | "main">>(
   list: readonly T[],
   active: Element | null,
): T | null {
   const focused = active && list.find((b) => b.el()?.contains(active));
   if (focused) return focused;
   for (let i = list.length - 1; i >= 0; i--) if (list[i]?.main) return list[i] ?? null;
   return null;
}

function onKey(e: KeyboardEvent) {
   if (e.repeat) return;
   const stop = isShortcutEvent(e, "stopTurn");
   const focus = !stop && isShortcutEvent(e, "focusPrompt");
   if (!stop && !focus) return;
   const b = pickKeyBox(boxes, document.activeElement);
   if (!b) return;
   if (stop) {
      if (!b.running()) return;
      e.preventDefault();
      e.stopPropagation();
      b.stop();
   } else {
      e.preventDefault();
      e.stopPropagation();
      b.focus();
   }
}

/** Adds a prompt box; returns the function that removes it. */
export function registerKeyBox(b: KeyBox): () => void {
   if (boxes.length === 0) window.addEventListener("keydown", onKey, true);
   boxes.push(b);
   return () => {
      const i = boxes.indexOf(b);
      if (i >= 0) boxes.splice(i, 1);
      if (boxes.length === 0) window.removeEventListener("keydown", onKey, true);
   };
}
