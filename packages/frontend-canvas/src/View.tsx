import type { SessionApi } from "@harness/api";
import { Button, Card, CardContent, CardHeader, CardTitle, Spinner } from "@harness/ui";
import { type CSSProperties, type ReactNode, useState } from "react";
import { Chats } from "./chat/Chats";
import { useCanvas } from "./store";
import { BoardView } from "./view/BoardView";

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

/** The canvas Frontend's View: the Session's board, or the state of its file while it is not ready. */
export function View({ api }: { api: SessionApi }) {
   const { status, error, store } = useCanvas(api);
   // The Master Chat's width while it takes the right side: the board's right panels move aside.
   const [chatRight, setChatRight] = useState(0);
   if (status === "ready")
      return (
         <Island style={{ "--cv-chat-right": `${chatRight}px` } as CSSProperties}>
            <BoardView sessionId={api.sessionId} store={store}>
               <Chats api={api} onRightInset={setChatRight} />
            </BoardView>
            {error && (
               <div
                  role="status"
                  className="pointer-events-none absolute bottom-16 left-1/2 max-w-md -translate-x-1/2 rounded-lg border bg-card px-3 py-2 text-xs text-destructive shadow-overlay"
               >
                  The board could not be saved: {error}. It is tried again with the next change.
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
