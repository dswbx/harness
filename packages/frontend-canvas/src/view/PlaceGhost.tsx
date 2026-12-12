import { useViewportStore } from "@xyflow/react";
import { type RefObject, useEffect, useState } from "react";
import type { Board } from "../board/board";
import { type Armed, type PlaceTool, useUi } from "../board/uiState";
import { DIFF_SIZE, ICON_SIZE, NOTE_SIZE, TASK_CARD_SIZE, TERMINAL_SIZE } from "../doc/make";

/** The size (canvas px) a click with place tool `tool` makes. */
const SIZE: Record<PlaceTool, readonly [number, number]> = {
   note: NOTE_SIZE,
   terminal: TERMINAL_SIZE,
   diff: DIFF_SIZE,
   icon: [ICON_SIZE, ICON_SIZE],
   task: TASK_CARD_SIZE,
};

const LABEL: Record<PlaceTool, string> = {
   note: "Note",
   terminal: "Terminal",
   diff: "Diff",
   icon: "Icon",
   task: "Task",
};

/** What the ghost says: the tool, or the picked task's title or icon's name. */
function labelOf(tool: PlaceTool, armed: Armed | null): string {
   if (armed && "title" in armed) return armed.title;
   if (armed && "icon" in armed) return armed.icon;
   return LABEL[tool];
}

/**
 * The outline of what a place tool puts down, at its default size, centered on the pointer over the
 * board `wrap` (screen px, `wrap`'s own box). Hidden while a button is down (a drag draws its own
 * box), off the board, and for Icon and Task until their picker armed them. Follows the pointer on its
 * own, so the board does not render on each move.
 */
export function PlaceGhost({
   board,
   wrap,
   tool,
}: {
   board: Board;
   wrap: RefObject<HTMLDivElement | null>;
   tool: PlaceTool;
}) {
   const armed = useUi(board.ui, (s) => s.armed);
   const zoom = useViewportStore((s) => s.transform[2]);
   const [at, setAt] = useState<{ x: number; y: number } | null>(null);
   useEffect(() => {
      const el = wrap.current;
      if (!el) return;
      const move = (e: PointerEvent) => {
         const t = e.target as Element | null;
         // Over the toolbar, a panel, a chat or an open subcanvas (its own zoom): no ghost.
         if (e.buttons !== 0 || t?.closest?.(".cv-ui, [data-cv-toolbar], .cv-frame-overlay"))
            return setAt(null);
         const r = el.getBoundingClientRect();
         setAt({ x: e.clientX - r.left, y: e.clientY - r.top });
      };
      const leave = () => setAt(null);
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerdown", leave);
      el.addEventListener("pointerleave", leave);
      return () => {
         el.removeEventListener("pointermove", move);
         el.removeEventListener("pointerdown", leave);
         el.removeEventListener("pointerleave", leave);
      };
   }, [wrap]);
   if (!at || ((tool === "icon" || tool === "task") && !armed)) return null;
   const [w, h] = SIZE[tool];
   const sw = w * zoom;
   const sh = h * zoom;
   return (
      <div
         data-testid="place-ghost"
         className="pointer-events-none absolute rounded-md border-[1.5px] border-dashed border-[var(--cv-sel)] bg-[color-mix(in_oklab,var(--cv-sel)_6%,transparent)]"
         style={{ left: at.x - sw / 2, top: at.y - sh / 2, width: sw, height: sh }}
         aria-hidden
      >
         {sh >= 20 && (
            <span className="absolute top-1 left-1.5 max-w-[calc(100%-12px)] truncate text-[11px] text-[var(--cv-sel)]">
               {labelOf(tool, armed)}
            </span>
         )}
      </div>
   );
}
