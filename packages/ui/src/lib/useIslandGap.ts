import { useSyncExternalStore } from "react";

/** Islands layout: <html> has `.islands` (Appearance: layout), never in the Quick overlay (`.overlay`). */
function islandsOn(): boolean {
   if (typeof document === "undefined") return false;
   const c = document.documentElement.classList;
   return c.contains("islands") && !c.contains("overlay");
}

/** The gap (px) between islands from the `--island-gap` CSS var, 0 when the layout is flat. */
export function islandGap(): number {
   if (!islandsOn()) return 0;
   const v = Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue("--island-gap"),
   );
   return Number.isFinite(v) && v >= 0 ? v : 8;
}

function subscribe(onChange: () => void) {
   const mo = new MutationObserver(onChange);
   mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
   return () => mo.disconnect();
}

/** {@link islandGap}, re-rendering when the layout changes. */
export function useIslandGap(): number {
   return useSyncExternalStore(subscribe, islandGap, () => 0);
}
