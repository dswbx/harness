import {
   Button,
   cn,
   Popover,
   PopoverAnchor,
   PopoverContent,
   ToggleGroup,
   ToggleGroupItem,
   Tooltip,
} from "@harness/ui";
import {
   ArrowUpRight,
   Braces,
   Circle,
   FileDiff,
   Frame,
   Hand,
   MessageCirclePlus,
   MessageSquarePlus,
   Minus,
   MousePointer2,
   Redo2,
   Shapes,
   Square,
   SquareCheck,
   SquareTerminal,
   StickyNote,
   Type,
   Undo2,
} from "lucide-react";
import { memo, useMemo } from "react";
import type { Board } from "../board/board";
import { PANEL, TASK_SIDE_W } from "../board/chrome";
import { useBoardTasks } from "../board/tasks";
import { type Tool, useUi } from "../board/uiState";
import { useDocSelect } from "../board/useDocSelect";
import type { CanvasDoc } from "../doc/schema";
import { IconPicker } from "./IconPicker";
import { TaskPicker } from "./TaskPicker";

const TOOLS: [Tool, string, string, typeof Hand][] = [
   ["select", "Select", "V", MousePointer2],
   ["hand", "Hand", "H", Hand],
   ["rect", "Rectangle", "R", Square],
   ["ellipse", "Ellipse", "O", Circle],
   ["text", "Text", "T", Type],
   ["arrow", "Arrow", "A", ArrowUpRight],
   ["line", "Line", "L", Minus],
   ["brace", "Curly brace", "B", Braces],
   ["frame", "Frame", "F", Frame],
   ["area", "Side chat", "S", MessageCirclePlus],
   ["comment", "Comment", "C", MessageSquarePlus],
];

/** Place tools: a click or drag on the board places one. Icon and Task open their picker first. */
const PLACES: [Tool, string, string, typeof Hand][] = [
   ["note", "Note", "M", StickyNote],
   ["task", "Task", "X", SquareCheck],
   ["icon", "Icon", "I", Shapes],
   ["terminal", "Terminal", "K", SquareTerminal],
   ["diff", "Diff", "D", FileDiff],
];

// The tooltip sets `data-state` on its trigger: the selected look keys on `aria-checked`.
const ITEM =
   "size-8 rounded-lg px-0 [&_svg]:size-[18px] aria-checked:bg-[var(--cv-sel)] aria-checked:text-white aria-checked:hover:text-white";

export const Toolbar = memo(function Toolbar({
   board,
   canUndo,
   canRedo,
}: {
   board: Board;
   canUndo: boolean;
   canRedo: boolean;
}) {
   const tool = useUi(board.ui, (s) => s.tool);
   const picker = useUi(board.ui, (s) => s.iconPicker);
   const taskPicker = useUi(board.ui, (s) => s.taskPicker);
   const taskOpen = useUi(board.ui, (s) => s.side?.kind === "task");
   // Centered in the part of the board the Master Chat (docked right) and the task panel leave free.
   const right = `var(--cv-chat-right, 0px)${taskOpen ? ` + ${TASK_SIDE_W}px + 0.75rem` : ""}`;
   // An open picker shows its tool as selected, before anything is picked.
   const value = picker ? "icon" : taskPicker ? "task" : tool;
   const pick = (t: Tool) => {
      if (t === "icon") return board.ui.set({ iconPicker: true, taskPicker: false });
      if (t === "task") return board.ui.set({ taskPicker: true, iconPicker: false });
      board.setTool(t);
   };
   const item = ([t, label, key, Icon]: (typeof TOOLS)[number]) => {
      const picks = t === "icon" || t === "task";
      const button = (
         <ToggleGroupItem
            value={t}
            aria-label={label}
            className={ITEM}
            // A click on the selected Icon or Task opens its picker again (the group sends no change).
            onClick={() => picks && tool === t && pick(t)}
         >
            <Icon />
         </ToggleGroupItem>
      );
      return (
         <Tooltip key={t} content={label} shortcut={[key]} side="bottom">
            {/* Icon and Task: their picker opens under the button. */}
            {picks ? <PopoverAnchor asChild>{button}</PopoverAnchor> : button}
         </Tooltip>
      );
   };
   return (
      <div
         data-cv-toolbar
         className={cn(
            PANEL,
            "absolute top-3 z-[12] flex -translate-x-1/2 items-center gap-0.5 p-1",
         )}
         style={{ left: `calc((100% - (${right})) / 2)` }}
      >
         <ToggleGroup
            type="single"
            aria-label="Tool"
            value={value}
            onValueChange={(v) => {
               if (v) pick(v as Tool);
            }}
            className="h-auto gap-0.5 rounded-none border-0 bg-transparent p-0"
         >
            {TOOLS.map(item)}
            <span className="mx-1 h-6 w-px bg-border" />
            {PLACES.map(([t, ...rest]) =>
               t === "icon" ? (
                  <Popover
                     key={t}
                     open={picker}
                     onOpenChange={(iconPicker) => board.ui.set({ iconPicker })}
                  >
                     {item([t, ...rest])}
                     <PopoverContent side="bottom" align="center" className="w-auto p-2">
                        <IconPicker onPick={board.armIcon} />
                     </PopoverContent>
                  </Popover>
               ) : t === "task" ? (
                  <Popover
                     key={t}
                     open={taskPicker}
                     onOpenChange={(open) => board.ui.set({ taskPicker: open })}
                  >
                     {item([t, ...rest])}
                     <PopoverContent side="bottom" align="center" className="w-auto p-0">
                        {taskPicker && (
                           <Picker
                              board={board}
                              onAdd={board.armTask}
                              onCreate={board.armNewTask}
                           />
                        )}
                     </PopoverContent>
                  </Popover>
               ) : (
                  item([t, ...rest])
               ),
            )}
         </ToggleGroup>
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
});

/** The tasks that have a card on the board, as one key (a string: stable while they stay). */
const taskCardKey = (doc: CanvasDoc) =>
   doc.elements.flatMap((e) => (e.type === "task" ? [e.taskId] : [])).join("\n");

/** The task picker with the live task list and the tasks that have a card on this board. */
function Picker({
   board,
   onAdd,
   onCreate,
}: {
   board: Board;
   onAdd: (taskId: string) => void;
   onCreate: (title: string) => void;
}) {
   const tasks = useBoardTasks();
   const key = useDocSelect(board, taskCardKey);
   const onBoard = useMemo(() => new Set(key ? key.split("\n") : []), [key]);
   return (
      <TaskPicker
         tasks={tasks.byId ? tasks.list : null}
         onBoard={onBoard}
         onAdd={onAdd}
         onCreate={onCreate}
      />
   );
}
