import { isShortcutEvent } from "@harness/api";

// "Allow permission request" (rebindable): answers the newest mounted pending request with its allow-once
// option. Cards register while mounted; the latest mounted wins.

export type AllowTarget = { allow: () => void };

const stack: AllowTarget[] = [];

function onKey(e: KeyboardEvent) {
   if (e.repeat || !isShortcutEvent(e, "allowPermission")) return;
   const t = stack[stack.length - 1];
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
