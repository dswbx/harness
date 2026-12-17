import type { AgentSwitch, SessionApi } from "@harness/api";
import { IssueRefProvider, useIssueRefs } from "@harness/frontend-kit/issueRefs";
import { PrRefProvider, usePrRefs } from "@harness/frontend-kit/prRefs";
import { Button, Card, CardContent, CardHeader, CardTitle, Spinner } from "@harness/ui";
import { type CSSProperties, type ReactNode, useEffect, useMemo, useState } from "react";
import { BoardTasksContext, useBoardTaskList } from "./board/tasks";
import { prsOn } from "./elements/liveLink";
import { type TaskHost, TaskSide } from "./side/TaskSide";
import { type CanvasStore, useCanvas } from "./store";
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

/** Gives the store the Linear issue cache: `canvas_get` and the link previews read it. */
function IssueLookup({ store }: { store: CanvasStore }) {
   const refs = useIssueRefs();
   const issues = refs?.store;
   const connected = !!refs?.connected;
   useEffect(() => {
      store.setIssueLookup(issues ? { connected, peek: issues.peek } : null);
      return () => store.setIssueLookup(null);
   }, [store, issues, connected]);
   return null;
}

/** Tells the store whether PR links show the PR (`gh` signed in): their page is not read then. */
function PrLookup({ store }: { store: CanvasStore }) {
   const on = prsOn(usePrRefs());
   useEffect(() => {
      store.setPrLookup(on);
      return () => store.setPrLookup(false);
   }, [store, on]);
   return null;
}

/**
 * The canvas Frontend's View: the Session's board, or the state of its file while it is not ready.
 * The task panel gets the host's `TaskDetail` and links (`TaskHost`). `agentSwitch`: the Master Chat's
 * prompt box offers the Agent > model menu (a Quick Session not used yet).
 */
export function View({
   api,
   TaskDetail,
   onOpenTasks,
   onStartFromTask,
   onOpenSession,
   sessions,
   agentSwitch,
}: { api: SessionApi; agentSwitch?: AgentSwitch } & TaskHost) {
   const { status, error, saveFailed, store } = useCanvas(api);
   // The task list for task cards and dependency lines (ADR 0041).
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
            {/* Linear issue and PR cards on links, and chips in the chats' prompts and messages. */}
            <IssueRefProvider api={api}>
               <PrRefProvider api={api}>
                  <IssueLookup store={store} />
                  <PrLookup store={store} />
                  <BoardTasksContext.Provider value={tasks}>
                     <BoardView
                        sessionId={api.sessionId}
                        store={store}
                        name={sessions?.find((x) => x.id === api.sessionId)?.title}
                     >
                        <Chats api={api} onRightInset={setChatRight} agentSwitch={agentSwitch} />
                        <TaskSide api={api} host={host} />
                     </BoardView>
                  </BoardTasksContext.Provider>
               </PrRefProvider>
            </IssueRefProvider>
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
