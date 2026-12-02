import type { SessionApi } from "@harness/api";
import { Button, Card, CardContent, CardHeader, CardTitle, Spinner } from "@harness/ui";
import { type CSSProperties, useState } from "react";
import { MasterChat } from "./chat/MasterChat";
import { useCanvas } from "./store";
import { BoardView } from "./view/BoardView";

/** The canvas Frontend's View: the Session's board, or the state of its file while it is not ready. */
export function View({ api }: { api: SessionApi }) {
   const { status, error, store } = useCanvas(api);
   // The Master Chat's width while it takes the right side: the board's right panels move aside.
   const [chatRight, setChatRight] = useState(0);
   if (status === "ready")
      return (
         <div
            className="relative h-full w-full"
            style={{ "--cv-chat-right": `${chatRight}px` } as CSSProperties}
         >
            <BoardView sessionId={api.sessionId} store={store}>
               <MasterChat api={api} onRightInset={setChatRight} />
            </BoardView>
            {error && (
               <div
                  role="status"
                  className="pointer-events-none absolute bottom-16 left-1/2 max-w-md -translate-x-1/2 rounded-lg border bg-card px-3 py-2 text-xs text-destructive shadow-overlay"
               >
                  The board could not be saved: {error}. It is tried again with the next change.
               </div>
            )}
         </div>
      );
   if (status === "loading")
      return (
         <div className="grid h-full place-items-center">
            <Spinner />
         </div>
      );
   return (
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
   );
}
