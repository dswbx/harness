import { errText, type SessionApi, type TaskDetailProps, type TaskPatch } from "@harness/api";
import { InlineMarkdown } from "@harness/frontend-kit/markdown";
import { PriorityMenu, StatusMenu } from "@harness/frontend-kit/tasks";
import { Button, Tooltip } from "@harness/ui";
import { MoveUpRight, X } from "lucide-react";
import { type ComponentType, useEffect, useMemo } from "react";
import { useBoard, useDoc } from "../board/board";
import { TASK_SIDE_W } from "../board/chrome";
import { useBoardTasks } from "../board/tasks";
import { useUi } from "../board/uiState";

/** What the host gave the View for the task panel: the lent `TaskDetail` and the links it passes on. */
export type TaskHost = Pick<
   TaskDetailProps,
   "onOpenTasks" | "onStartFromTask" | "onOpenSession" | "sessions"
> & { TaskDetail?: ComponentType<TaskDetailProps> };

/**
 * The task panel (ADR 0040): the open task in full on a card at the board's right, left of the Master
 * Chat when that takes the right side. The full panel is the `TaskDetail` a Frontend lends through the
 * host; without one, the title, status, priority and "Open in All tasks". "Add to board" on a
 * dependency places its card left of the open task's card. Closes once the task is deleted. Must
 * render inside `BoardView`.
 */
export function TaskSide({ api, host }: { api: SessionApi; host: TaskHost }) {
   const board = useBoard();
   const side = useUi(board.ui, (s) => s.side);
   const id = side?.kind === "task" ? side.id : null;
   const tasks = useBoardTasks();
   const gone = !!id && !!tasks.byId && !tasks.byId.has(id);
   useEffect(() => {
      if (gone) board.closeSide();
   }, [gone, board]);
   if (!id || gone) return null;
   return (
      <section
         aria-label="Task"
         data-side-card
         style={{ width: TASK_SIDE_W }}
         className="pointer-events-auto absolute top-3 right-[calc(0.75rem+var(--cv-chat-right,0px))] bottom-[3.75rem] z-30 flex max-w-[calc(100%-1.5rem)] flex-col overflow-hidden rounded-xl border bg-card text-card-foreground shadow-overlay"
         onKeyDown={(e) => {
            // Menus, popovers and editors in the panel take their own Escape first (and mark it handled).
            if (e.key !== "Escape" || e.defaultPrevented) return;
            e.preventDefault();
            e.stopPropagation();
            board.closeSide();
            // Keys go to the board again.
            (document.activeElement as HTMLElement | null)?.blur();
         }}
      >
         {host.TaskDetail ? (
            <Lent api={api} id={id} host={host} TaskDetail={host.TaskDetail} />
         ) : (
            <TaskFallback id={id} onOpenTasks={host.onOpenTasks} />
         )}
      </section>
   );
}

function Lent({
   api,
   id,
   host,
   TaskDetail,
}: {
   api: SessionApi;
   id: string;
   host: TaskHost;
   TaskDetail: ComponentType<TaskDetailProps>;
}) {
   const board = useBoard();
   const doc = useDoc(board);
   // The tasks with a card: their dependencies get no "Add to board".
   const placed = useMemo(
      () => new Set(doc.elements.flatMap((e) => (e.type === "task" ? [e.taskId] : []))),
      [doc],
   );
   // Cards go next to the open task's card; a task with no card here offers none.
   const canPlace = placed.has(id);
   return (
      <TaskDetail
         api={api}
         id={id}
         onOpen={board.openTask}
         onClose={board.closeSide}
         onOpenTasks={host.onOpenTasks}
         onStartFromTask={host.onStartFromTask}
         onOpenSession={host.onOpenSession}
         sessions={host.sessions}
         onPlaceTask={canPlace ? board.placeTask : undefined}
         placed={placed}
      />
   );
}

/** The task panel without a lent `TaskDetail`: title, status, priority and "Open in All tasks". */
export function TaskFallback({
   id,
   onOpenTasks,
}: {
   id: string;
   onOpenTasks?: (taskId?: string) => void;
}) {
   const board = useBoard();
   const tasks = useBoardTasks();
   const task = tasks.byId?.get(id);
   const change = (patch: TaskPatch) =>
      void tasks
         .update(id, patch)
         .catch((e) => board.notify(`The task could not be changed: ${errText(e)}`));
   return (
      <div className="flex flex-col gap-3 px-4 pt-2.5 pb-4">
         <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1 pt-0.5 text-[15px] font-medium select-text">
               {task ? (
                  <InlineMarkdown>{task.title}</InlineMarkdown>
               ) : (
                  <span className="text-sm text-muted-foreground/60">Loading…</span>
               )}
            </div>
            <Tooltip content="Close" side="bottom">
               <Button
                  size="icon"
                  variant="ghost"
                  className="-mr-1.5 size-7 shrink-0"
                  aria-label="Close task"
                  onClick={board.closeSide}
               >
                  <X />
               </Button>
            </Tooltip>
         </div>
         {task && (
            <div className="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-x-2 gap-y-2 text-xs">
               <span className="text-muted-foreground">Status</span>
               <div>
                  <StatusMenu status={task.status} onChange={(status) => change({ status })} />
               </div>
               <span className="text-muted-foreground">Priority</span>
               <div>
                  <PriorityMenu
                     priority={task.priority}
                     onChange={(priority) => change({ priority })}
                  />
               </div>
               <span className="text-muted-foreground">Id</span>
               <span className="select-text">{id}</span>
            </div>
         )}
         {onOpenTasks && (
            <Button
               size="sm"
               variant="outline"
               className="self-start"
               onClick={() => onOpenTasks(id)}
            >
               <MoveUpRight /> Open in All tasks
            </Button>
         )}
      </div>
   );
}
