import { isOpen, localDay, type TaskPatch, type TaskStatus, type TaskSummary } from "@harness/api";
import { InlineMarkdown } from "@harness/frontend-kit/markdown";
import {
   dueTone,
   formatDue,
   META_CHIP,
   PriorityIcon,
   PriorityMenu,
   StatusIcon,
   StatusMenu,
   WaitsOnChip,
} from "@harness/frontend-kit/tasks";
import { cn } from "@harness/ui";
import { CalendarDays } from "lucide-react";
import type { ReactNode } from "react";

/** Below this size (canvas px) a task card shows its title only. */
export const SMALL_CARD = { w: 180, h: 76 };

/**
 * A task card's look (ADR 0040). `task`: the live task; `null` when it is gone (a deleted task:
 * dashed, "Deleted task · t39"); `undefined` while the task list loads. `small`: the title only.
 * `onChange`: a status or priority pick (absent: shown, not changeable). `waitsOn`: open blockers.
 */
export function TaskCard({
   taskId,
   task,
   waitsOn = 0,
   small = false,
   onChange,
   footer,
}: {
   taskId: string;
   task: TaskSummary | null | undefined;
   waitsOn?: number;
   small?: boolean;
   onChange?: (patch: TaskPatch) => void;
   /** More at the end of the chip row. */
   footer?: ReactNode;
}) {
   if (task === null)
      return (
         <div
            data-state="deleted"
            className="flex h-full w-full items-center justify-center overflow-hidden rounded-xl border border-dashed border-muted-foreground/50 bg-muted/30 px-3 text-xs text-muted-foreground"
         >
            <span className="truncate">
               Deleted task · <span className="font-mono select-text">{taskId}</span>
            </span>
         </div>
      );
   const done = task ? !isOpen(task.status) : false;
   const frame = cn(
      "flex h-full w-full flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-sm",
      // Dimmed content on an opaque card: what is under it does not show through.
      done && "[&>*]:opacity-60",
   );
   const title = (
      <div
         className={cn(
            "font-medium leading-snug break-words",
            small ? "truncate text-sm" : "line-clamp-2 text-sm",
            done && "text-muted-foreground line-through",
            !task && "text-muted-foreground",
         )}
      >
         {task ? <InlineMarkdown variant="quiet">{task.title}</InlineMarkdown> : "Loading…"}
      </div>
   );
   if (small || !task)
      return (
         <div data-state={task ? "small" : "loading"} className={cn(frame, "justify-center px-3")}>
            {title}
         </div>
      );
   const today = localDay();
   const open = isOpen(task.status);
   const props = Object.entries(task.props);
   const setStatus = (status: TaskStatus) => onChange?.({ status });
   return (
      <div data-state={done ? "done" : "open"} className={cn(frame, "gap-1.5 px-3 pt-2.5 pb-2.5")}>
         <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {onChange ? (
               <span className="nodrag nopan">
                  <StatusMenu status={task.status} onChange={setStatus} variant="icon" />
               </span>
            ) : (
               <StatusIcon status={task.status} />
            )}
            <span className="font-mono select-text">{task.id}</span>
            <span className="flex-1" />
            {onChange ? (
               <span className="nodrag nopan">
                  <PriorityMenu
                     priority={task.priority}
                     onChange={(priority) => onChange({ priority })}
                     variant="icon"
                  />
               </span>
            ) : (
               task.priority !== "none" && <PriorityIcon priority={task.priority} />
            )}
         </div>
         {title}
         {task.excerpt && (
            <div className="line-clamp-2 min-h-0 text-xs leading-snug break-words text-muted-foreground">
               {task.excerpt}
            </div>
         )}
         <div className="mt-auto flex min-w-0 flex-wrap items-center gap-1 overflow-hidden pt-0.5">
            {waitsOn > 0 && <WaitsOnChip count={waitsOn} />}
            {props.map(([k, v]) => (
               <span key={k} className={META_CHIP} title={`${k}: ${v}`}>
                  <span className="truncate">{v}</span>
               </span>
            ))}
            {task.due && (
               <span className={cn(META_CHIP, dueTone(task.due, today, open))}>
                  <CalendarDays className="size-2.5" />
                  {formatDue(task.due, today)}
               </span>
            )}
            {footer}
         </div>
      </div>
   );
}
