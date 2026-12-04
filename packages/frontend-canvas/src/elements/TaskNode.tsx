import { errText, isOpen, openBlockers, type TaskPatch } from "@harness/api";
import { cn } from "@harness/ui";
import { type NodeProps, NodeResizer } from "@xyflow/react";
import { Plus } from "lucide-react";
import { useSyncExternalStore } from "react";
import { useBoard } from "../board/board";
import { depsNotOnBoard } from "../board/deps";
import type { FlowNode } from "../board/flow";
import { externalSession, useBoardTasks } from "../board/tasks";
import { useUi } from "../board/uiState";
import { TASK_CARD_LIMITS } from "../doc/make";
import type { TaskElement } from "../doc/schema";
import { HiddenHandle, resizeGesture, resizerLook, useShift } from "./nodeParts";
import { DETAIL_HEIGHT, TaskCard } from "./TaskCard";

/**
 * A `task` element (ADR 0040): a card for one Task, drawn from the live task list. The board keeps
 * only the box and the id. Status and priority changes go to the task store. A task that is gone
 * shows as deleted: it can be moved, resized and deleted, nothing else.
 */
export function TaskNode({ id, data, selected }: NodeProps<FlowNode>) {
   const board = useBoard();
   const tasks = useBoardTasks();
   const el = data.el as TaskElement;
   const single = useUi(board.ui, (s) => s.selection.length === 1);
   const hover = useUi(board.ui, (s) => s.hoverTarget === id);
   // A dependency drag points here: "ok" (blue) or "loop" (red, a drop does nothing).
   const depTarget = useUi(board.ui, (s) =>
      s.depTarget?.id === id ? (s.depTarget.loop ? "loop" : "ok") : null,
   );
   const canConnect = useUi(board.ui, (s) => s.tool === "select" && !s.space);
   const shift = useShift(board);
   const task = tasks.byId ? (tasks.byId.get(el.taskId) ?? null) : undefined;
   // Tasks this one waits on that have no card: "+N not on board" adds them.
   const notOnBoard = () => (tasks.byId ? depsNotOnBoard(board.doc(), tasks.byId, el.taskId) : []);
   const missing = useSyncExternalStore(board.store.subscribe, () => notOnBoard().length);
   const external = task ? externalSession(tasks, task) : null;
   const onChange = (patch: TaskPatch) =>
      void tasks
         .update(el.taskId, patch)
         .catch((e) => board.notify(`The task could not be changed: ${errText(e)}`));
   return (
      <div
         className={cn(
            "group/task relative h-full w-full",
            hover && "cv-drop-target",
            depTarget === "ok" && "cv-dep-target",
            depTarget === "loop" && "cv-dep-loop",
         )}
      >
         <HiddenHandle />
         <TaskCard
            taskId={el.taskId}
            task={task}
            detail={el.h >= DETAIL_HEIGHT}
            outside={!!external}
            session={external?.title}
            waitsOn={task && isOpen(task.status) ? openBlockers(tasks.list, task.id) : 0}
            onChange={onChange}
         />
         {missing > 0 && (
            // Above the card's top-right corner, outside the card so it never squeezes the meta line.
            <button
               type="button"
               title="Add the tasks it waits on to the board"
               onClick={(e) => {
                  e.stopPropagation();
                  board.placeTaskCards(id, notOnBoard());
               }}
               onDoubleClick={(e) => e.stopPropagation()}
               className="nodrag nopan absolute right-0 bottom-full mb-1 flex items-center gap-0.5 rounded-full border border-dashed border-muted-foreground/40 bg-card px-1.5 py-px text-[11px] leading-4 whitespace-nowrap text-muted-foreground hover:bg-accent hover:text-foreground"
            >
               <Plus className="size-2.5" />
               {missing} not on board
            </button>
         )}
         {task && canConnect && (
            // The connect handle: drag it to another task card to make that task wait on this one
            // (`useBoardGestures`, ADR 0040).
            <div
               data-dep-from={id}
               title="Drag to a task that waits on this one (Alt: follow-up)"
               className="nodrag nopan cv-dep-handle opacity-0 group-hover/task:opacity-100"
            />
         )}
         <NodeResizer
            isVisible={selected && single}
            keepAspectRatio={shift}
            minWidth={TASK_CARD_LIMITS.minW}
            minHeight={TASK_CARD_LIMITS.minH}
            maxWidth={TASK_CARD_LIMITS.maxW}
            maxHeight={TASK_CARD_LIMITS.maxH}
            {...resizeGesture(board)}
            {...resizerLook}
         />
      </div>
   );
}
