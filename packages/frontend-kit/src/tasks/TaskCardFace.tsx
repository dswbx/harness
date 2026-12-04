import { isOpen, type TaskSummary } from "@harness/api";
import { cn } from "@harness/ui";
import { MoveUpRight } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { InlineMarkdown } from "../markdown/InlineMarkdown";
import { dueTone, formatDue } from "./due";
import { PriorityIcon } from "./PriorityMenu";
import { STATUS_LABEL, StatusIcon } from "./StatusMenu";
import { WaitsOnChip } from "./WaitsOnChip";

/** The title's text and classes, for a `renderTitle` that makes it another element (a button). */
export type TaskCardTitle = { className: string; children: ReactNode };

/**
 * A task card's look, shared by the Graph view and the canvas board (ADR 0041): the status icon, then the title
 * (one line, struck when not open), the excerpt when `detail`, and one meta line (waits on, priority, due, other
 * Session, Session title), or the status when there is no meta. `outside`: a task of another Session (dashed).
 * `session`: a Session title for the meta line. `icon` replaces the status icon (a status menu); `renderTitle`
 * renders the title as another element; `children` come after the text. Other props go to the root.
 */
export function TaskCardFace({
   task,
   waitsOn,
   detail,
   today,
   outside = false,
   session,
   icon,
   renderTitle,
   className,
   children,
   ...rest
}: {
   task: TaskSummary;
   /** Open blockers (`openBlockers`). */
   waitsOn: number;
   detail: boolean;
   today: string;
   outside?: boolean;
   session?: string | null;
   icon?: ReactNode;
   renderTitle?: (title: TaskCardTitle) => ReactNode;
} & ComponentProps<"div">) {
   const open = isOpen(task.status);
   const meta = [
      waitsOn > 0 && <WaitsOnChip key="waits" count={waitsOn} />,
      task.priority !== "none" && (
         <PriorityIcon key="p" priority={task.priority} className="size-3" />
      ),
      task.due && (
         <span key="due" className={cn("shrink-0", dueTone(task.due, today, open))}>
            {formatDue(task.due, today)}
         </span>
      ),
      outside && (
         <span key="out" className="flex shrink-0 items-center gap-0.5">
            Other session <MoveUpRight className="size-2.5" />
         </span>
      ),
      session && (
         <span key="s" className="truncate">
            {session}
         </span>
      ),
   ].filter(Boolean);
   const title: TaskCardTitle = {
      className: cn(
         "w-full truncate text-left leading-[18px]",
         !open && "text-muted-foreground line-through",
      ),
      children: <InlineMarkdown variant="quiet">{task.title}</InlineMarkdown>,
   };
   return (
      <div
         {...rest}
         className={cn(
            "flex items-center gap-2 rounded-lg border px-2.5 text-[13px]",
            outside ? "border-dashed border-foreground/25 text-muted-foreground" : "bg-card",
            className,
         )}
      >
         {icon ?? <StatusIcon status={task.status} />}
         <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            {renderTitle ? (
               renderTitle(title)
            ) : (
               <div className={title.className}>{title.children}</div>
            )}
            {detail && task.excerpt && (
               <span className="truncate text-[11px] leading-4 text-muted-foreground">
                  {task.excerpt}
               </span>
            )}
            <span className="flex h-5 w-full items-center gap-1.5 overflow-hidden text-[11px] whitespace-nowrap text-muted-foreground">
               {meta.length > 0 ? meta : STATUS_LABEL[task.status]}
            </span>
         </div>
         {children}
      </div>
   );
}
