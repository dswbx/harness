import type { SessionApi } from "@harness/api";
import { Button, Card, CardContent, CardHeader, CardTitle } from "@harness/ui";
import { useCanvas } from "./store";

/**
 * Placeholder until the board lands (plan `docs/plans/canvas-frontend.md`, step 3): the Canvas
 * Document's state, and the way out of a broken file.
 */
export function View({ api }: { api: SessionApi }) {
   const { status, doc, error, store } = useCanvas(api);
   const broken = status === "broken" || status === "unreadable";
   return (
      <div className="grid h-full place-items-center bg-[radial-gradient(var(--color-border)_1px,transparent_1px)] bg-size-[16px_16px] p-6">
         <Card className="max-w-sm">
            <CardHeader>
               <CardTitle>{broken ? "The board file cannot be read" : "Board"}</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 text-sm text-muted-foreground">
               {status === "loading" && <p>Loading…</p>}
               {status === "ready" && (
                  <p>
                     {doc.elements.length} elements. Shapes, text and the chat come in a later
                     version.
                  </p>
               )}
               {broken && <p>{error}</p>}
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
