import { formatVoiceTime, type VoiceTurnTimeline } from "@harness/api";
import { cn } from "@harness/ui";
import { Mic } from "lucide-react";
import { useState } from "react";
import { plural } from "../../lib/plural";
import { voiceActionIcon } from "../../voice/actionIcon";
import { formatVoiceDuration } from "../../voice/model";

/** The name of the timeline attachment a prompt with voice gets (the core's `TIMELINE_ATTACHMENT`). */
export const VOICE_TIMELINE_FILE = "voice-timeline.md";

/** `Voice 0:10 · 21 words · 3 actions`: what the Agent got. */
export function voiceCardLabel(v: VoiceTurnTimeline): string {
   return [
      `Voice ${formatVoiceDuration(v.duration_ms ?? 0)}`,
      plural(v.words ?? 0, "word"),
      plural(v.actions ?? 0, "action"),
   ].join(" · ");
}

/**
 * A Voice Recording a sent message carried (B): a footer bar in the bubble with its counts and "Show
 * timeline". Open, one row per sentence or action: time, icon, text. Rendered from the Session Log
 * (`TurnStarted.voice_timelines`): what the Agent got, after the user's exclusions.
 */
export function VoiceCard({ voice }: { voice: VoiceTurnTimeline }) {
   const [open, setOpen] = useState(false);
   const label = voiceCardLabel(voice);
   const items = voice.items ?? [];
   return (
      <div className="-mx-1 mt-2 border-t pt-1.5">
         <div className="flex select-none items-center gap-1.5 text-ui-sm text-muted-foreground">
            <Mic className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate tabular-nums">{label}</span>
            <div className="flex-1" />
            {items.length > 0 && (
               <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setOpen((o) => !o)}
                  className="shrink-0 rounded px-1 font-medium hover:text-foreground"
               >
                  {open ? "Hide timeline" : "Show timeline"}
               </button>
            )}
         </div>
         {open && (
            <div
               role="list"
               aria-label="Voice timeline"
               className="mt-1.5 grid grid-cols-[auto_auto_1fr] items-baseline gap-x-2 gap-y-1 pb-0.5 text-xs"
            >
               {items.map((r) => {
                  const action = r.kind === "action";
                  const Icon = action ? voiceActionIcon(r.action_kind) : Mic;
                  return (
                     <div
                        key={`${r.kind}-${r.t_ms}-${r.action ?? r.text}`}
                        role="listitem"
                        className="contents"
                     >
                        <span className="select-none font-mono tabular-nums text-muted-foreground">
                           {formatVoiceTime(r.t_ms)}
                        </span>
                        <Icon
                           className={cn(
                              "size-3.5 translate-y-0.5 self-start",
                              action ? "text-sky-600 dark:text-sky-400" : "text-muted-foreground",
                           )}
                           aria-label={action ? "Action" : "Speech"}
                        />
                        <span
                           className={cn("select-text", action && "text-sky-700 dark:text-sky-300")}
                        >
                           {action ? r.text : `“${r.text}”`}
                        </span>
                     </div>
                  );
               })}
               {(voice.excluded ?? 0) > 0 && (
                  <span className="col-span-3 select-none text-muted-foreground">
                     {plural(voice.excluded ?? 0, "action")} left out by you
                  </span>
               )}
               {(voice.more ?? 0) > 0 && (
                  <span className="col-span-3 select-none text-muted-foreground">
                     {plural(voice.more ?? 0, "more row")} in {VOICE_TIMELINE_FILE}
                  </span>
               )}
            </div>
         )}
      </div>
   );
}
