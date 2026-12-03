import { Button, cn, ToggleGroup, ToggleGroupItem, Tooltip } from "@harness/ui";
import {
   ArrowUpRight,
   Circle,
   Hand,
   Minus,
   MousePointer2,
   Redo2,
   Square,
   SquareDashedMousePointer,
   SquareTerminal,
   StickyNote,
   Type,
   Undo2,
} from "lucide-react";
import type { Board } from "../board/board";
import { PANEL } from "../board/chrome";
import type { Insertable } from "../board/keys";
import { type Tool, useUi } from "../board/uiState";

const TOOLS: [Tool, string, string, typeof Hand][] = [
   ["select", "Select", "V", MousePointer2],
   ["hand", "Hand", "H", Hand],
   ["rect", "Rectangle", "R", Square],
   ["ellipse", "Ellipse", "O", Circle],
   ["text", "Text", "T", Type],
   ["arrow", "Arrow", "A", ArrowUpRight],
   ["line", "Line", "N", Minus],
   ["area", "Side chat on an area", "L", SquareDashedMousePointer],
];

const INSERTS: [Insertable, string, string, typeof Hand][] = [
   ["note", "Note", "M", StickyNote],
   ["terminal", "Terminal", "K", SquareTerminal],
];

// The tooltip sets `data-state` on its trigger: the selected look keys on `aria-checked`.
const ITEM =
   "size-8 rounded-lg px-0 [&_svg]:size-[18px] aria-checked:bg-[var(--cv-sel)] aria-checked:text-white aria-checked:hover:text-white";

export function Toolbar({
   board,
   canUndo,
   canRedo,
   onInsert,
}: {
   board: Board;
   canUndo: boolean;
   canRedo: boolean;
   /** Puts a note or a terminal in the middle of the view. */
   onInsert: (what: Insertable) => void;
}) {
   const tool = useUi(board.ui, (s) => s.tool);
   return (
      <div
         data-cv-toolbar
         className={cn(
            PANEL,
            "absolute top-3 left-1/2 flex -translate-x-1/2 items-center gap-0.5 p-1",
         )}
      >
         <ToggleGroup
            type="single"
            aria-label="Tool"
            value={tool}
            onValueChange={(v) => {
               if (v) board.setTool(v as Tool);
            }}
            className="h-auto gap-0.5 rounded-none border-0 bg-transparent p-0"
         >
            {TOOLS.map(([t, label, key, Icon]) => (
               <Tooltip key={t} content={label} shortcut={[key]} side="bottom">
                  <ToggleGroupItem value={t} aria-label={label} className={ITEM}>
                     <Icon />
                  </ToggleGroupItem>
               </Tooltip>
            ))}
         </ToggleGroup>
         <span className="mx-1 h-6 w-px bg-border" />
         {INSERTS.map(([what, label, key, Icon]) => (
            <Tooltip key={what} content={label} shortcut={[key]} side="bottom">
               <Button
                  variant="ghost"
                  size="icon"
                  aria-label={label}
                  className="size-8 rounded-lg text-muted-foreground [&_svg]:size-[18px]"
                  onClick={() => onInsert(what)}
               >
                  <Icon />
               </Button>
            </Tooltip>
         ))}
         <span className="mx-1 h-6 w-px bg-border" />
         <Tooltip content="Undo" shortcut={["⌘", "Z"]} side="bottom">
            <Button
               variant="ghost"
               size="icon"
               aria-label="Undo"
               className="size-8 rounded-lg text-muted-foreground [&_svg]:size-[18px]"
               disabled={!canUndo}
               onClick={board.undo}
            >
               <Undo2 />
            </Button>
         </Tooltip>
         <Tooltip content="Redo" shortcut={["⌘", "⇧", "Z"]} side="bottom">
            <Button
               variant="ghost"
               size="icon"
               aria-label="Redo"
               className="size-8 rounded-lg text-muted-foreground [&_svg]:size-[18px]"
               disabled={!canRedo}
               onClick={board.redo}
            >
               <Redo2 />
            </Button>
         </Tooltip>
      </div>
   );
}
