import { Card, CardContent, CardHeader, CardTitle } from "@harness/ui";

/** Placeholder until the board lands (plan `docs/plans/canvas-frontend.md`, step 3): an empty board. */
export function View() {
   return (
      <div className="grid h-full place-items-center bg-[radial-gradient(var(--color-border)_1px,transparent_1px)] bg-size-[16px_16px] p-6">
         <Card className="max-w-sm">
            <CardHeader>
               <CardTitle>Empty board</CardTitle>
            </CardHeader>
            <CardContent className="text-sm text-muted-foreground">
               The canvas is not ready yet. Shapes, text and the chat come in a later version.
            </CardContent>
         </Card>
      </div>
   );
}
