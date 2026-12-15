/**
 * Whether a press on `target` is outside an open side chat: not on its card, a pin, a menu or popover,
 * a dialog or a selection comment. The open subcanvas is a dialog too, but a press in it is outside,
 * as on the board.
 */
export function isOutsideSide(target: EventTarget | null): boolean {
   const t = target as Element | null;
   if (typeof t?.closest !== "function") return false;
   return !t.closest(
      "[data-side-card], [data-pin], [data-comment], [data-radix-popper-content-wrapper], [role=dialog]:not(.cv-frame-overlay), [data-selection-comment]",
   );
}
