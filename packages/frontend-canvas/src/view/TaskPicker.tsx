import { isOpen, type TaskSummary } from "@harness/api";
import { InlineMarkdown } from "@harness/frontend-kit/markdown";
import { StatusIcon } from "@harness/frontend-kit/tasks";
import {
   Button,
   Command,
   CommandEmpty,
   CommandInput,
   CommandItem,
   CommandList,
   Input,
} from "@harness/ui";
import { useMemo, useState } from "react";

/** Open tasks first, then the rest; newest first in each. */
export function pickerOrder(tasks: readonly TaskSummary[]): TaskSummary[] {
   const num = (t: TaskSummary) => Number(t.id.slice(1)) || 0;
   return [...tasks].sort(
      (a, b) => Number(isOpen(b.status)) - Number(isOpen(a.status)) || num(b) - num(a),
   );
}

const LABEL = "text-[11px] font-semibold tracking-wider text-muted-foreground uppercase";

/**
 * The Task tool's popover (ADR 0041): "New task" makes a task with this title (Enter or Create),
 * "Add existing" searches the task list by title or id (`t12`). A task that has a card on the board
 * is marked "on board"; picking it selects that card. The caller puts the card in the middle of the view.
 */
export function TaskPicker({
   tasks,
   onBoard,
   onCreate,
   onAdd,
}: {
   /** The live task list; null while it loads. */
   tasks: readonly TaskSummary[] | null;
   /** The tasks with a card on the board. */
   onBoard: ReadonlySet<string>;
   onCreate: (title: string) => void;
   onAdd: (taskId: string) => void;
}) {
   const [title, setTitle] = useState("");
   const items = useMemo(() => pickerOrder(tasks ?? []), [tasks]);
   const create = () => {
      const t = title.trim();
      if (t) onCreate(t);
   };
   return (
      <div className="flex w-[25rem] flex-col select-none">
         <div className="flex flex-col gap-2 border-b p-2.5">
            <label htmlFor="cv-new-task" className={LABEL}>
               New task
            </label>
            <div className="flex gap-1.5">
               <Input
                  id="cv-new-task"
                  autoFocus
                  value={title}
                  placeholder="Title"
                  onChange={(e) => setTitle(e.target.value)}
                  onKeyDown={(e) => {
                     if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                     e.preventDefault();
                     create();
                  }}
                  className="h-8"
               />
               <Button size="sm" className="h-8" disabled={!title.trim()} onClick={create}>
                  Create
               </Button>
            </div>
         </div>
         <div className="flex flex-col gap-1.5 pt-2.5">
            <span className={`${LABEL} px-2.5`}>Add existing</span>
            <Command label="Add existing task">
               <CommandInput placeholder="Search tasks or type t12" aria-label="Search tasks" />
               <CommandList
                  label="Tasks"
                  className="max-h-[min(18rem,calc(var(--radix-popover-content-available-height,18rem)-9rem))]"
               >
                  <CommandEmpty>{tasks ? "No tasks found." : "Loading…"}</CommandEmpty>
                  {items.map((t) => {
                     const placed = onBoard.has(t.id);
                     return (
                        <CommandItem
                           key={t.id}
                           value={t.id}
                           keywords={[t.title]}
                           onSelect={() => onAdd(t.id)}
                           className={placed ? "text-muted-foreground" : undefined}
                        >
                           <StatusIcon status={t.status} />
                           <span className="shrink-0 font-mono text-[11.5px] text-muted-foreground">
                              {t.id}
                           </span>
                           <span className="min-w-0 flex-1 truncate">
                              <InlineMarkdown variant="quiet">{t.title}</InlineMarkdown>
                           </span>
                           {placed && (
                              <span className="shrink-0 rounded-full bg-muted px-1.5 py-px text-[11px] text-muted-foreground">
                                 on board
                              </span>
                           )}
                        </CommandItem>
                     );
                  })}
               </CommandList>
            </Command>
         </div>
      </div>
   );
}
