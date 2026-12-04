import { type TaskDetailProps, useTasks } from "@harness/api";
import { OpenSession } from "@harness/frontend-kit/lib";
import { useMemo } from "react";
import type { PanelCtx } from "../../panels/contract";
import type { SessionInfo } from "./ListView";
import { TaskDetail } from "./TaskDetail";

/**
 * `TaskDetail` as chat lends it to the host (`Frontend.TaskDetail`), e.g. for the canvas's task panel
 * (ADR 0040): the task list, the host links and the Session titles come from its props.
 */
export function LentTaskDetail({
   api,
   id,
   onOpen,
   onClose,
   onOpenTasks,
   onStartFromTask,
   onOpenSession,
   sessions,
   onPlaceTask,
   placed,
}: TaskDetailProps) {
   const tasks = useTasks(api);
   const host = useMemo<PanelCtx["host"]>(
      () => ({ openTasks: onOpenTasks, startFromTask: onStartFromTask }),
      [onOpenTasks, onStartFromTask],
   );
   const byId = useMemo(
      () => sessions && new Map<string, SessionInfo>(sessions.map((s) => [s.id, s])),
      [sessions],
   );
   const place = useMemo(
      () => onPlaceTask && { onPlace: onPlaceTask, placed: placed ?? new Set<string>() },
      [onPlaceTask, placed],
   );
   return (
      <OpenSession.Provider value={onOpenSession ?? null}>
         <TaskDetail
            key={id}
            api={api}
            id={id}
            tasks={tasks}
            host={host}
            sessions={byId}
            onOpen={onOpen}
            onClose={onClose}
            place={place}
         />
      </OpenSession.Provider>
   );
}
