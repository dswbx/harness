import { errText, isOpen, openBlockers, type TaskPatch } from "@harness/api";
import { META_CHIP } from "@harness/frontend-kit/tasks";
import { cn } from "@harness/ui";
import { type NodeProps, NodeResizer } from "@xyflow/react";
import { Plus } from "lucide-react";
import { useSyncExternalStore } from "react";
import { useBoard } from "../board/board";
import { depsNotOnBoard } from "../board/deps";
import type { FlowNode } from "../board/flow";
import { useBoardTasks } from "../board/tasks";
import { useUi } from "../board/uiState";
import type { TaskElement } from "../doc/schema";
import { HiddenHandle, resizeGesture, resizerLook, useShift } from "./nodeParts";
import { SMALL_CARD, TaskCard } from "./TaskCard";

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
   const shift = useShift(board);
   const task = tasks.byId ? (tasks.byId.get(el.taskId) ?? null) : undefined;
   const small = el.w < SMALL_CARD.w || el.h < SMALL_CARD.h;
   // Tasks this one waits on that have no card: "+N not on board" adds them.
   const notOnBoard = () => (tasks.byId ? depsNotOnBoard(board.doc(), tasks.byId, el.taskId) : []);
   const missing = useSyncExternalStore(board.store.subscribe, () => notOnBoard().length);
   const onChange = (patch: TaskPatch) =>
      void tasks
         .update(el.taskId, patch)
         .catch((e) => board.notify(`The task could not be changed: ${errText(e)}`));
   return (
      <div className={cn("relative h-full w-full", hover && "cv-drop-target")}>
         <HiddenHandle />
         <TaskCard
            taskId={el.taskId}
            task={task}
            small={small}
            waitsOn={task && isOpen(task.status) ? openBlockers(tasks.list, task.id) : 0}
            onChange={onChange}
            footer={
               missing > 0 && (
                  <button
                     type="button"
                     title="Add the tasks it waits on to the board"
                     onClick={(e) => {
                        e.stopPropagation();
                        board.placeTaskCards(id, notOnBoard());
                     }}
                     onDoubleClick={(e) => e.stopPropagation()}
                     className={cn(
                        META_CHIP,
                        "nodrag nopan ml-auto border border-dashed border-muted-foreground/40 bg-transparent hover:bg-accent hover:text-foreground",
                     )}
                  >
                     <Plus className="size-2.5" />
                     {missing} not on board
                  </button>
               )
            }
         />
         <NodeResizer
            isVisible={selected && single}
            keepAspectRatio={shift}
            minWidth={120}
            minHeight={40}
            {...resizeGesture(board)}
            {...resizerLook}
         />
      </div>
   );
}
