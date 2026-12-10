import type { VoiceState } from "@harness/api";
import { cn, Spinner, Tooltip } from "@harness/ui";
import { Mic, Square } from "lucide-react";
import type { HoldKey } from "./holdKey";
import { holdKeyChips } from "./holdKey";
import type { VoicePhase } from "./model";

const mb = (bytes: number) => Math.round(bytes / 1_000_000);

/**
 * The mic next to the paperclip (ADR 0044). Ready: click starts, click again stops (or hold `holdKey`).
 * Downloading: disabled, the tooltip says how far. While recording the icon is a stop square in a ring
 * that follows the input level.
 */
export function MicButton({
   state,
   phase,
   level,
   holdKey,
   disabled,
   onClick,
}: {
   state: VoiceState;
   phase: VoicePhase;
   /** RMS of the last chunk, 0..1. */
   level: number;
   holdKey: HoldKey | null;
   disabled?: boolean;
   onClick: () => void;
}) {
   const base =
      "relative grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground disabled:opacity-50";
   if (state.type === "Downloading")
      return (
         <Tooltip
            content={`Voice input is downloading (${mb(state.done)} / ${mb(state.total)} MB)`}
         >
            {/* A disabled button gets no pointer events: the span holds the tooltip. */}
            <span className="inline-grid">
               <button type="button" className={base} aria-label="Voice input" disabled>
                  <Mic className="size-4" />
               </button>
            </span>
         </Tooltip>
      );
   const recording = phase === "recording";
   const busy = phase === "starting" || phase === "stopping";
   const label = recording ? "Stop recording" : busy ? "Voice input is busy" : "Talk";
   // Speech RMS is about 0.01-0.2: a ring from 0 to 3 px.
   const ring = recording ? Math.min(3, Math.sqrt(level) * 8) : 0;
   return (
      <Tooltip
         content={
            recording
               ? "Stop and put the text in the box (Esc cancels)"
               : holdKey
                 ? "Talk to the Agent (or hold the key)"
                 : "Talk to the Agent"
         }
         shortcut={holdKey && !recording ? holdKeyChips(holdKey) : undefined}
      >
         <button
            type="button"
            className={cn(base, recording && "text-destructive hover:text-destructive")}
            aria-label={label}
            aria-pressed={recording}
            disabled={disabled || phase === "stopping"}
            onClick={onClick}
         >
            {busy ? (
               <Spinner className="size-4" />
            ) : recording ? (
               <>
                  <span
                     aria-hidden
                     className="absolute inset-0.5 rounded-full bg-destructive/15 transition-[box-shadow] duration-100"
                     style={{ boxShadow: `0 0 0 ${ring.toFixed(1)}px var(--destructive)` }}
                  />
                  <Square className="relative size-3 fill-current" />
               </>
            ) : (
               <Mic className="size-4" />
            )}
         </button>
      </Tooltip>
   );
}
