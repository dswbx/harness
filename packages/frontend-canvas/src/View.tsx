import type { SessionApi } from "@harness/api";
import { Button, Card, CardContent, CardHeader, CardTitle, Spinner } from "@harness/ui";
import { type CSSProperties, type ReactNode, useMemo, useState } from "react";
import { BoardTasksContext, useBoardTaskList } from "./board/tasks";
import { type TaskHost, TaskSide } from "./side/TaskSide";
import { useCanvas } from "./store";
import { BoardView } from "./view/BoardView";
import { Chats } from "./view/Chats";

/**
 * Islands layout: the board is one island, like the chat's: rounded on the ground, one gap from the
 * sidebar island and from the right edge (where the chat has its stripe). It starts under the
 * Session header and reaches the bottom, as the chat does.
 */
function Island({ children, style }: { children: ReactNode; style?: CSSProperties }) {
   return (
      <div
         className="relative h-full islands:mx-[var(--island-gap)] islands:overflow-hidden islands:rounded-island islands:bg-background"
         style={style}
      >
         {children}
      </div>
   );
}

/**
 * The canvas Frontend's View: the Session's board, or the state of its file while it is not ready.
 * The task panel gets the host's `TaskDetail` and links (`TaskHost`).
 */
export function View({
   api,
   TaskDetail,
   onOpenTasks,
   onStartFromTask,
   onOpenSession,
   sessions,
}: { api: SessionApi } & TaskHost) {
   const { status, error, saveFailed, store } = useCanvas(api);
   // The task list for task cards and dependency lines (ADR 0040).
   const tasks = useBoardTaskList(api, sessions);
   // The Master Chat's width while it takes the right side: the board's right panels move aside.
   const [chatRight, setChatRight] = useState(0);
   const host = useMemo<TaskHost>(
      () => ({ TaskDetail, onOpenTasks, onStartFromTask, onOpenSession, sessions }),
      [TaskDetail, onOpenTasks, onStartFromTask, onOpenSession, sessions],
   );
   if (status === "ready")
      return (
         <Island style={{ "--cv-chat-right": `${chatRight}px` } as CSSProperties}>
            <BoardTasksContext.Provider value={tasks}>
               <BoardView sessionId={api.sessionId} store={store}>
                  <Chats api={api} onRightInset={setChatRight} />
                  <TaskSide api={api} host={host} />
               </BoardView>
            </BoardTasksContext.Provider>
            {saveFailed && (
               <div
                  role="status"
                  className="absolute bottom-16 left-1/2 flex max-w-md -translate-x-1/2 items-center gap-3 rounded-lg border bg-card px-3 py-2 text-xs shadow-overlay"
               >
                  <span className="text-destructive">
                     The board could not be saved: {error}. It is tried again with the next change.
                  </span>
                  <Button size="sm" variant="outline" onClick={() => void store.flush()}>
                     Try again
                  </Button>
               </div>
            )}
         </Island>
      );
   if (status === "loading")
      return (
         <Island>
            <div className="grid h-full place-items-center">
               <Spinner />
            </div>
         </Island>
      );
   return (
      <Island>
         <div className="grid h-full place-items-center p-6">
            <Card className="max-w-sm">
               <CardHeader>
                  <CardTitle>The board file cannot be read</CardTitle>
               </CardHeader>
               <CardContent className="flex flex-col gap-3 text-sm text-muted-foreground">
                  <p>{error}</p>
                  {status === "broken" && (
                     <Button size="sm" variant="outline" onClick={() => void store.recover()}>
                        Keep a copy and start over
                     </Button>
                  )}
                  {status === "unreadable" && (
                     <Button size="sm" variant="outline" onClick={() => void store.recover()}>
                        Try again
                     </Button>
                  )}
               </CardContent>
            </Card>
         </div>
      </Island>
   );
}
