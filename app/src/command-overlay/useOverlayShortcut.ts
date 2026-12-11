import { useEffect } from "react";
import { RECORDING_ATTR } from "../settings/hotkey";

/** ⌘K toggles the Command Overlay. Capture phase, so a terminal or an editor never eats it. */
export function useOverlayShortcut(toggle: () => void) {
   useEffect(() => {
      const onKey = (e: KeyboardEvent) => {
         // The shortcut recorder takes every key while it records.
         if ((e.target as Element | null)?.closest?.(`[${RECORDING_ATTR}]`)) return;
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
