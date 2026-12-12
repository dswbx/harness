// The last double-click, so the caret lands where the user clicked. `caretRangeFromPoint` takes
// screen coordinates after React Flow's CSS transform, so this works at any zoom.
let lastDbl = { x: 0, y: 0, t: 0 };
let listening = false;

/** Starts noting double-clicks (once per window). */
export function trackDoubleClicks() {
   if (listening) return;
   listening = true;
   window.addEventListener(
      "dblclick",
      (e) => {
         lastDbl = { x: e.clientX, y: e.clientY, t: Date.now() };
      },
      true,
   );
}

/**
 * Where the caret goes in `el` when editing starts: the place of a double-click just now (a range
 * there, or "end" when it was elsewhere), else "all" (select all).
 */
export function caretStart(el: HTMLElement): Range | "end" | "all" {
   if (Date.now() - lastDbl.t >= 600) return "all";
   const hit = document.caretRangeFromPoint?.(lastDbl.x, lastDbl.y);
   return hit && el.contains(hit.startContainer) ? hit : "end";
}

/**
 * Calls `start` each frame until it returns true. A new element is hidden until React Flow measured
 * it, and a hidden one takes no focus (a few seconds at most: frames are slow in a background window).
 * Returns the stop.
 */
export function retryEachFrame(start: () => boolean): () => void {
   const until = Date.now() + 5000;
   let raf = 0;
   const retry = () => {
      if (start() || Date.now() > until) return;
      raf = requestAnimationFrame(retry);
   };
   retry();
   return () => cancelAnimationFrame(raf);
}
