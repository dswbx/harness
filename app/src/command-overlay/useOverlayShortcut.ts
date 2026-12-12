import { isShortcutEvent } from "@harness/api";
import { useEffect } from "react";

/** The Command palette key (⌘K unless the user changed it) toggles the Command Overlay. Capture phase, so a terminal or an editor never eats it. */
export function useOverlayShortcut(toggle: () => void) {
   useEffect(() => {
      const onKey = (e: KeyboardEvent) => {
         // Not while the shortcut recorder records: `isShortcutEvent` checks.
         if (!isShortcutEvent(e, "commandPalette")) return;
         e.preventDefault();
         e.stopPropagation();
         toggle();
      };
      window.addEventListener("keydown", onKey, true);
      return () => window.removeEventListener("keydown", onKey, true);
   }, [toggle]);
}
