import {
   inSession,
   type SessionApi,
   type TaskPatch,
   type TaskSummary,
   useTasks,
   type ViewSessions,
} from "@harness/api";
import { createContext, useContext, useMemo } from "react";

// The live task list for the board's task cards (ADR 0041): one `useTasks` per board, given to the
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
   /** The board's Session: a task not part of it is external (`externalSession`). */
   sessionId?: string;
   /** The host's live Session titles; absent: use the title the task stored. */
   sessions?: ViewSessions;
};

/**
 * For a task card: null when the task is part of the board's Session, else `{ title }`, the title of
 * the Session it came from (null when it has no origin). Derived, never stored.
 */
export function externalSession(
   bt: Pick<BoardTasks, "sessionId" | "sessions">,
   task: TaskSummary,
): { title: string | null } | null {
   if (!bt.sessionId || inSession(task, bt.sessionId)) return null;
   const origin = task.origin_session_id;
   if (!origin) return { title: null };
   if (!bt.sessions) return { title: task.origin_title ?? origin };
   const live = bt.sessions.find((s) => s.id === origin);
   return { title: live ? live.title : `${task.origin_title ?? "Session"} (deleted)` };
}

const NONE: BoardTasks = { list: [], byId: null, update: () => Promise.resolve() };

export const BoardTasksContext = createContext<BoardTasks>(NONE);

export const useBoardTasks = (): BoardTasks => useContext(BoardTasksContext);

/** The task list as `BoardTasks`, from the list `useTasks` gives (null while loading). */
export function boardTasks(
   tasks: readonly TaskSummary[] | null,
   update: BoardTasks["update"],
   session: Pick<BoardTasks, "sessionId" | "sessions"> = {},
): BoardTasks {
   return {
      list: tasks ?? [],
      byId: tasks ? new Map(tasks.map((t) => [t.id, t])) : null,
      update,
      ...session,
   };
}

/** `BoardTasks` for the View: the window's one task list (`useTasks`) and `api.updateTask`. */
export function useBoardTaskList(api: SessionApi, sessions?: ViewSessions): BoardTasks {
   const tasks = useTasks(api);
   return useMemo(
      () =>
         boardTasks(tasks, (id, patch) => api.updateTask(id, patch), {
            sessionId: api.sessionId,
            sessions,
         }),
      [tasks, api, sessions],
   );
}
