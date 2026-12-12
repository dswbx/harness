import { isShortcutEvent } from "@harness/api";

// "Allow permission request" (rebindable): answers the newest mounted pending request with its allow-once
// option. Cards register while mounted; the latest mounted one that is visible wins.

export type AllowTarget = {
   allow: () => void;
   /** The card's element: a card in a hidden tab or panel is never answered by key. */
   el: () => HTMLElement | null;
};

/** Shown on screen: not in a hidden tab, panel or collapsed part. */
const visible = (el: HTMLElement | null) =>
   !!el &&
   (typeof el.checkVisibility === "function" ? el.checkVisibility() : el.offsetParent !== null);

/** The newest target whose card is visible. */
export function pickAllowTarget(list: readonly AllowTarget[]): AllowTarget | null {
   for (let i = list.length - 1; i >= 0; i--) {
      const t = list[i];
      if (t && visible(t.el())) return t;
   }
   return null;
}

const stack: AllowTarget[] = [];

function onKey(e: KeyboardEvent) {
   if (e.repeat || !isShortcutEvent(e, "allowPermission")) return;
   const t = pickAllowTarget(stack);
   if (!t) return;
   e.preventDefault();
   e.stopPropagation();
   t.allow();
}

/** Adds a pending request that can be allowed by key; returns the function that removes it. */
export function registerAllowTarget(t: AllowTarget): () => void {
   if (stack.length === 0) window.addEventListener("keydown", onKey, true);
   stack.push(t);
   return () => {
      const i = stack.indexOf(t);
      if (i >= 0) stack.splice(i, 1);
      if (stack.length === 0) window.removeEventListener("keydown", onKey, true);
   };
}
