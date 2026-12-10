import { liveText, type VoiceModel } from "./model";

/** Live text while recording: final words solid, words still changing dimmed; hints below. */
export function VoiceLiveText({ model }: { model: VoiceModel }) {
   const { final, partial } = liveText(model);
   const status =
      model.phase === "starting"
         ? "Starting the mic…"
         : model.phase === "stopping"
           ? "Finishing…"
           : "Listening… Esc cancels.";
   return (
      <div className="grid gap-0.5 px-1 pb-1.5 text-sm" aria-live="polite" aria-label="Live text">
         <p>
            {final && <span>{final} </span>}
            {partial && <span className="text-muted-foreground/60">{partial}</span>}
            {!final && !partial && <span className="text-muted-foreground">{status}</span>}
         </p>
         {model.silent && model.phase === "recording" && (
            <p className="text-xs text-amber-600 dark:text-amber-400">
               No sound from the mic. Check the input device in System Settings &gt; Sound.
            </p>
         )}
         {model.warning && <p className="text-xs text-muted-foreground">{model.warning}</p>}
      </div>
   );
}
