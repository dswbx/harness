import { useEffect } from "react";

/** ⌘K toggles the Command Overlay. Capture phase, so a terminal or an editor never eats it. */
export function useOverlayShortcut(toggle: () => void) {
   useEffect(() => {
      const onKey = (e: KeyboardEvent) => {
         if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.key.toLowerCase() !== "k")
            return;
         e.preventDefault();
         e.stopPropagation();
         toggle();
      };
      window.addEventListener("keydown", onKey, true);
      return () => window.removeEventListener("keydown", onKey, true);
   }, [toggle]);
}
