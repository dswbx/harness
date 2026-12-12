// Whether ⌘ (Meta) is held, for gestures that skip snapping while it is.

let down = false;

if (typeof window !== "undefined" && window.addEventListener) {
   const sync = (e: KeyboardEvent) => {
      down = e.metaKey;
   };
   window.addEventListener("keydown", sync, true);
   window.addEventListener("keyup", sync, true);
   window.addEventListener("blur", () => {
      down = false;
   });
}

export const metaDown = (): boolean => down;
