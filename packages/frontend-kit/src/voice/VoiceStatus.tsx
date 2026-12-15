import { Crosshair, TriangleAlert } from "lucide-react";
import { formatVoiceDuration, type VoiceModel } from "./model";

/**
 * The status of a recording in the prompt box footer, where the model and mode pickers are (no new
 * line comes in): starting (also while the mic gives only zeros, see `MIC_WAIT_MS`), the time and what is active while recording, a hint when the mic is silent,
 * "Finishing…" while it stops, and "Recording cancelled" for a short time after Escape. One line; it is
 * cut on a narrow box.
 */
export function VoiceStatus({ model, cancelled }: { model: VoiceModel; cancelled: boolean }) {
   return (
      <div
         role="status"
         aria-label="Voice input"
         aria-live="off"
         className="flex min-w-0 flex-1 select-none items-center gap-1.5 whitespace-nowrap px-1.5 text-xs text-muted-foreground"
      >
         <Status model={model} cancelled={cancelled} />
      </div>
   );
}

function Status({ model, cancelled }: { model: VoiceModel; cancelled: boolean }) {
   switch (model.phase) {
      case "starting":
         return <span className="truncate">Esc cancels</span>;
      case "stopping":
         return <span className="truncate">Finishing…</span>;
      case "recording":
         if (!model.micLive) return <span className="truncate">Starting the mic…</span>;
         if (model.silent)
            return (
               <span className="flex min-w-0 items-center gap-1.5 text-amber-600 dark:text-amber-400">
                  <TriangleAlert className="size-3 shrink-0" />
                  <span className="truncate">
                     No sound from the mic. Check System Settings › Sound.
                  </span>
               </span>
            );
         return (
            <>
               <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-destructive" />
               <span className="shrink-0 tabular-nums text-foreground">
                  {formatVoiceDuration(model.audioMs)}
               </span>
               <span aria-hidden>·</span>
               {model.warning ? (
                  <span className="truncate">{model.warning}</span>
               ) : model.context ? (
                  <span className="flex min-w-0 items-center gap-1" title={model.context}>
                     <Crosshair className="size-3 shrink-0" />
                     <span className="truncate">{model.context}</span>
                  </span>
               ) : (
                  <span className="truncate">Esc cancels</span>
               )}
            </>
         );
      default:
         return cancelled ? <span className="truncate">Recording cancelled</span> : null;
   }
}
