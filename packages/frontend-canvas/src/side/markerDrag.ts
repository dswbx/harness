import { type PointerEvent as ReactPointerEvent, useRef, useState } from "react";
import { type Board, newGestureKey } from "../board/board";
import type { Pt } from "../doc/geometry";
import type { Op } from "../doc/ops";

/** How far (screen px) a press moves before it is a drag, not a click. */
const DRAG_MIN = 4;

/**
 * Dragging a marker (a side chat's pin or a comment) to move it. `start` on the marker's pointer
 * down; on the drop, `ops(dx, dy)` makes the move in canvas px (the screen offset divided by the
 * layer's zoom then, `zoom()`) from the element as it is then, applied as one undo step. While it drags, `shift` moves the marker's drawn spot (and
 * its outline and card); `wasDrag` tells the click that ends a drag to do nothing.
 */
export function useMarkerDrag(board: Board) {
   const [drag, setDrag] = useState<{ id: string; dx: number; dy: number } | null>(null);
   const dragged = useRef(false);

   const start = (
      id: string,
      zoom: () => number,
      e: ReactPointerEvent,
      ops: (dx: number, dy: number) => Op[],
   ) => {
      if (e.button !== 0) return;
      const marker = e.currentTarget as HTMLElement;
      const sx = e.clientX;
      const sy = e.clientY;
      dragged.current = false;
      const at = (ev: PointerEvent) => ({ dx: ev.clientX - sx, dy: ev.clientY - sy });
      const move = (ev: PointerEvent) => {
         const d = at(ev);
         if (!dragged.current && Math.hypot(d.dx, d.dy) < DRAG_MIN) return;
         dragged.current = true;
         setDrag({ id, ...d });
      };
      const end = (ev: PointerEvent) => {
         window.removeEventListener("pointermove", move);
         window.removeEventListener("pointerup", end);
         window.removeEventListener("pointercancel", end);
         setDrag(null);
         if (ev.type === "pointercancel") dragged.current = false; // No click follows to clear it.
         if (!dragged.current) return;
         // The press focused the marker: give the keys (Cmd+Z) back to the board.
         marker.blur();
         const d = at(ev);
         const z = zoom();
         board.apply(ops(Math.round(d.dx / z), Math.round(d.dy / z)), {
            undoKey: newGestureKey("marker-move"),
         });
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);
   };

   const shift = (id: string, p: Pt): Pt =>
      drag?.id === id ? { x: p.x + drag.dx, y: p.y + drag.dy } : p;

   /** Whether the click now ends a drag (then it should not open or close anything). */
   const wasDrag = () => {
      const d = dragged.current;
      dragged.current = false;
      return d;
   };

   return { draggingId: drag?.id ?? null, start, shift, wasDrag };
}
