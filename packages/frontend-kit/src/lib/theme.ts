import { useSyncExternalStore } from "react";

function subscribeRoot(cb: () => void) {
   const o = new MutationObserver(cb);
   o.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
   return () => o.disconnect();
}
/** Follows the app's `.dark` class. git-diff-view only knows light/dark; colors come from our tokens (diffView.css). */
export const useIsDark = () =>
   useSyncExternalStore(subscribeRoot, () => document.documentElement.classList.contains("dark"));

/** The code font size in px (Appearance, `--code-font-size` on <html>). git-diff-view takes a number. */
export const useCodeFontSize = () =>
   useSyncExternalStore(subscribeRoot, () => {
      const n = Number.parseFloat(
         getComputedStyle(document.documentElement).getPropertyValue("--code-font-size"),
      );
      return Number.isFinite(n) && n > 0 ? n : 12;
   });
