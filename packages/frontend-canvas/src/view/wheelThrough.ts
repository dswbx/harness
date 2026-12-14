/**
 * A ref callback: the wheel over the element (a closed side chat's pin, the minimized Main Thread)
 * goes to what is under it, so the board pans, zooms or scrolls a note as if the element was not
 * there. A copy of the event is sent to the topmost element under the pointer outside it.
 */
export function wheelThrough(el: HTMLElement | null) {
   if (!el) return;
   const wheel = (e: WheelEvent) => {
      // A copy sent here before (it does not come back here, but stay safe).
      if (!e.isTrusted) return;
      const under = document.elementsFromPoint(e.clientX, e.clientY).find((n) => !el.contains(n));
      if (!under) return;
      // Not passive: a pinch must not zoom the page.
      e.preventDefault();
      e.stopPropagation();
      // The event works as the init: its getters give the deltas, the point and the keys.
      under.dispatchEvent(new WheelEvent("wheel", e));
   };
   el.addEventListener("wheel", wheel, { passive: false });
   return () => el.removeEventListener("wheel", wheel);
}
