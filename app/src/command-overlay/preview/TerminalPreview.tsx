import { Badge } from "@harness/ui";
import { Highlighted } from "../highlight";
import type { OverlayHit } from "../types";

/** A live Terminal or App log hit: its lines in mono, matches marked. Gone when the shell or App ends. */
export function TerminalPreview({
   hit,
   sessionTitle,
}: {
   hit: OverlayHit;
   sessionTitle: string | null;
}) {
   return (
      <div className="flex flex-col gap-3">
         <div className="flex flex-col gap-1">
            <h3 className="flex items-center gap-2 text-base font-semibold">
               {hit.title}
               <Badge variant="success" className="px-1.5 py-0 text-[10px]">
                  Live
               </Badge>
            </h3>
            {sessionTitle && <p className="text-xs text-muted-foreground">{sessionTitle}</p>}
         </div>
         <pre className="overflow-auto rounded-md border bg-background p-3 font-mono text-xs leading-5">
            <Highlighted text={hit.snippet} ranges={hit.snippetRanges} />
         </pre>
         <p className="text-xs text-muted-foreground">
            Output in memory only: it is gone when the {hit.kind === "app" ? "App" : "shell"} ends.
         </p>
      </div>
   );
}
