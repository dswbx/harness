import { type SessionApi, type TaskPatch, type TaskSummary, useTasks } from "@harness/api";
import { createContext, useContext, useMemo } from "react";

// The live task list for the board's task cards (ADR 0040): one `useTasks` per board, given to the
// nodes and the dependency lines through a context. Task cards keep only the task id: the rest
// (title, status, deps) comes from here.

export type BoardTasks = {
   /** All tasks, oldest first. Empty while loading. */
   list: readonly TaskSummary[];
   /** The tasks by id; null while the list loads (a card then is not "deleted" yet). */
   byId: ReadonlyMap<string, TaskSummary> | null;
   /**
    * Changes a task in the task store (last write wins, ADR 0028). The board shows the change when
    * `TasksChanged` comes back, not before. Rejects when the store refuses it.
    */
   update: (id: string, patch: TaskPatch) => Promise<unknown>;
};

const NONE: BoardTasks = { list: [], byId: null, update: () => Promise.resolve() };

export const BoardTasksContext = createContext<BoardTasks>(NONE);

export const useBoardTasks = (): BoardTasks => useContext(BoardTasksContext);

/** The task list as `BoardTasks`, from the list `useTasks` gives (null while loading). */
export function boardTasks(
   tasks: readonly TaskSummary[] | null,
   update: BoardTasks["update"],
): BoardTasks {
   return {
      list: tasks ?? [],
      byId: tasks ? new Map(tasks.map((t) => [t.id, t])) : null,
      update,
   };
}

/** `BoardTasks` for the View: the window's one task list (`useTasks`) and `api.updateTask`. */
export function useBoardTaskList(api: SessionApi): BoardTasks {
   const tasks = useTasks(api);
   return useMemo(() => boardTasks(tasks, (id, patch) => api.updateTask(id, patch)), [tasks, api]);
}
