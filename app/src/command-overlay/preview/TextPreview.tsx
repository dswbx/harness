import { Highlighted } from "../highlight";
import type { OverlayHit } from "../types";

/** A Shared Artifact or task hit: its title and the matched text. */
export function TextPreview({ hit, label }: { hit: OverlayHit; label: string }) {
   return (
      <div className="flex flex-col gap-3">
         <div className="flex flex-col gap-0.5">
            <p className="text-[11px] font-medium text-muted-foreground">{label}</p>
            <h3 className="select-text text-base font-semibold leading-snug">
               <Highlighted text={hit.title} ranges={hit.titleRanges} />
            </h3>
         </div>
         {hit.snippet && (
            <p className="select-text whitespace-pre-wrap rounded-md border bg-background p-3 text-sm leading-relaxed">
               <Highlighted text={hit.snippet} ranges={hit.snippetRanges} />
            </p>
         )}
      </div>
   );
}
