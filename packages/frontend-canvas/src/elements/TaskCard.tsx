import { isOpen, localDay, type TaskPatch, type TaskSummary } from "@harness/api";
import { StatusMenu, TaskCardFace } from "@harness/frontend-kit/tasks";
import type { ReactNode } from "react";

/** From this height (canvas px) a task card shows the excerpt: the Graph view's detail card height. */
export const DETAIL_HEIGHT = 64;

/** The frame of a card with no task (deleted, loading): dashed, as the Graph view's outside card. */
const EMPTY =
   "flex h-full w-full items-center overflow-hidden rounded-lg border border-dashed border-foreground/25 px-2.5 text-[13px] text-muted-foreground";

/**
 * A task card's look (ADR 0040): the kit's `TaskCardFace`, as in the Graph view. `task`: the live
 * task; `null` when it is gone (a deleted task: dashed, "Deleted task · t39"); `undefined` while the
 * task list loads. `detail`: the excerpt too. `onChange`: a status pick (absent: shown, not
 * changeable). `waitsOn`: open blockers. `footer`: more at the end of the card.
 */
export function TaskCard({
   taskId,
   task,
   waitsOn = 0,
   detail = false,
   onChange,
   footer,
}: {
   taskId: string;
   task: TaskSummary | null | undefined;
   waitsOn?: number;
   detail?: boolean;
   onChange?: (patch: TaskPatch) => void;
   footer?: ReactNode;
}) {
   if (task === null)
      return (
         <div data-state="deleted" className={EMPTY}>
            <span className="truncate">
               Deleted task · <span className="font-mono select-text">{taskId}</span>
            </span>
         </div>
      );
   if (!task)
      return (
         <div data-state="loading" className={EMPTY}>
            <span className="truncate">Loading…</span>
         </div>
      );
   return (
      <TaskCardFace
         data-state={isOpen(task.status) ? "open" : "done"}
         task={task}
         waitsOn={waitsOn}
         detail={detail}
         today={localDay()}
         icon={
            onChange && (
               // The trigger is wider than the icon: the negative margin keeps the text where the icon puts it.
               <span className="nodrag nopan -mx-[3px] flex shrink-0">
                  <StatusMenu
                     status={task.status}
                     onChange={(status) => onChange({ status })}
                     variant="icon"
                  />
               </span>
            )
         }
         className="h-full w-full overflow-hidden text-card-foreground"
      >
         {footer}
      </TaskCardFace>
   );
}
