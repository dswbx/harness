import { type ShortcutId, useShortcutKeys } from "@harness/api";
import { cn, ToggleGroup, ToggleGroupItem, Tooltip } from "@harness/ui";
import { memo, useLayoutEffect, useRef } from "react";
import type { Board } from "../board/board";
import { PANEL } from "../board/chrome";
import { useUi } from "../board/uiState";
import { SIZES, type Size } from "../doc/look";
import type { Mark } from "../doc/runs";
import { MARK_BUTTONS, PRESSED, SIZE_LABEL } from "./textFormat";

/** Gap between the bar and the text, px. */
const GAP = 8;
/** Least distance from the board's edge, px. */
const EDGE = 8;

const CHECKED =
   "aria-checked:bg-background aria-checked:text-foreground aria-checked:shadow-sm dark:aria-checked:bg-accent";

/** Keeps the editor's selection: a press on the bar must not move focus out of the text. */
const keepFocus = (e: { preventDefault(): void }) => e.preventDefault();

function MarkButton({
   board,
   mark,
   label,
   id,
   icon: Icon,
}: {
   board: Board;
   mark: Mark;
   label: string;
   id: ShortcutId;
   icon: (typeof MARK_BUTTONS)[number]["icon"];
}) {
   const keys = useShortcutKeys(id);
   return (
      <Tooltip content={label} shortcut={keys} side="top">
         <ToggleGroupItem
            value={mark}
            aria-label={label}
            className={cn("size-8 rounded-md px-0", PRESSED)}
            onMouseDown={keepFocus}
            onClick={() => board.richEditor?.mark(mark)}
         >
            <Icon className="size-4" />
         </ToggleGroupItem>
      </Tooltip>
   );
}

/**
 * The bar over the text being edited while some of it is selected (`UiState.format`, set by the rich
 * editor): bold, italic, underline, strikethrough and the size of the selection. It floats above the
 * selection at the same size at any zoom, and follows the text when the board moves. A press on it
 * keeps the editor's focus and selection. In screen space, so a React Flow node toolbar does not fit:
 * an arrow's label is no node.
 */
export const FormatBar = memo(function FormatBar({ board }: { board: Board }) {
   const format = useUi(board.ui, (s) => s.format);
   const bar = useRef<HTMLDivElement>(null);
   const on = format !== null;
   useLayoutEffect(() => {
      const el = bar.current;
      const box = el?.offsetParent;
      if (!on || !el || !box) return;
      let raf = 0;
      let last = "";
      const place = () => {
         const a = board.richEditor?.anchor();
         if (a) {
            const b = box.getBoundingClientRect();
            const w = el.offsetWidth;
            const h = el.offsetHeight;
            const x = a.left + a.width / 2 - b.left - w / 2;
            const above = a.top - b.top - h - GAP;
            // Above the selection; below it when there is no room above.
            const y = above >= EDGE ? above : a.bottom - b.top + GAP;
            const left = Math.round(Math.max(EDGE, Math.min(x, b.width - w - EDGE)));
            const top = Math.round(Math.max(EDGE, Math.min(y, b.height - h - EDGE)));
            const at = `${left},${top}`;
            if (at !== last) {
               last = at;
               el.style.transform = `translate(${left}px, ${top}px)`;
            }
         }
         raf = requestAnimationFrame(place);
      };
      place();
      return () => cancelAnimationFrame(raf);
   }, [on, board]);
   if (!format) return null;
   const marks = MARK_BUTTONS.filter((m) => format[m.mark] === "on").map((m) => m.mark);
   return (
      <div
         ref={bar}
         role="toolbar"
         aria-label="Text format"
         className={cn(
            PANEL,
            "absolute top-0 left-0 z-[14] flex items-center gap-1 p-1 select-none",
         )}
         // Out of sight until placed (the first frame).
         style={{ transform: "translate(-9999px, 0)" }}
         onMouseDown={keepFocus}
      >
         <ToggleGroup
            type="multiple"
            aria-label="Marks"
            value={marks}
            className="h-auto gap-0.5 rounded-none border-0 bg-transparent p-0"
         >
            {MARK_BUTTONS.map((m) => (
               <MarkButton key={m.mark} board={board} {...m} />
            ))}
         </ToggleGroup>
         <span className="mx-0.5 h-5 w-px bg-border" />
         <ToggleGroup
            type="single"
            aria-label="Size"
            value={format.size === "mixed" || format.size === null ? "" : format.size}
            onValueChange={(v) => v && board.richEditor?.size(v as Size)}
            className="rounded-lg"
         >
            {SIZES.map((size) => (
               <Tooltip key={size} content={SIZE_LABEL[size].label} side="top">
                  <ToggleGroupItem
                     value={size}
                     aria-label={SIZE_LABEL[size].label}
                     className={cn("min-w-7 rounded-md px-1.5", CHECKED)}
                     onMouseDown={keepFocus}
                  >
                     {SIZE_LABEL[size].text}
                  </ToggleGroupItem>
               </Tooltip>
            ))}
         </ToggleGroup>
      </div>
   );
});
