import {
   DropdownMenu,
   DropdownMenuContent,
   DropdownMenuItem,
   DropdownMenuTrigger,
   useCopied,
} from "@harness/ui";
import { Check, Copy, Mic, Trash2, X } from "lucide-react";
import type { VoiceChipItem } from "./chips";
import { formatVoiceDuration } from "./model";

/** What "Copy debug reference" copies: enough for an agent to find the Voice Bundle. */
export const debugReference = (sessionId: string, recordingId: string) =>
   `session ${sessionId} · recording ${recordingId}`;

/**
 * A stopped Voice Recording in the prompt box (pattern of `ContextChip`): its length and word count. Its
 * timeline goes with the next message. The menu copies a debug reference or discards it; X discards it too.
 * The text it put in the box stays.
 */
export function VoiceChip({
   item,
   sessionId,
   onDiscard,
}: {
   item: VoiceChipItem;
   sessionId: string;
   onDiscard: () => void;
}) {
   const [copied, copy] = useCopied();
   const label = `Voice ${formatVoiceDuration(item.durationMs)} · ${item.words} ${item.words === 1 ? "word" : "words"}`;
   return (
      <span className="flex min-w-0 max-w-full items-center gap-1 rounded-md border bg-muted py-1 pl-1.5 pr-1 text-xs">
         <DropdownMenu>
            <DropdownMenuTrigger asChild>
               <button
                  type="button"
                  className="flex min-w-0 items-center gap-1.5 rounded-sm hover:text-foreground"
                  aria-label={`${label}: options`}
               >
                  <Mic className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate tabular-nums">{label}</span>
               </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-52">
               <DropdownMenuItem
                  onSelect={(e) => {
                     e.preventDefault();
                     void copy(debugReference(sessionId, item.recordingId));
                  }}
               >
                  {copied ? <Check /> : <Copy />} Copy debug reference
               </DropdownMenuItem>
               <DropdownMenuItem onSelect={onDiscard}>
                  <Trash2 /> Discard
               </DropdownMenuItem>
            </DropdownMenuContent>
         </DropdownMenu>
         <button
            type="button"
            className="shrink-0 rounded-full p-0.5 text-muted-foreground hover:text-foreground"
            aria-label="Discard voice recording"
            onClick={onDiscard}
         >
            <X className="size-3" />
         </button>
      </span>
   );
}

/** The voice chips of a prompt box. */
export function VoiceChips({
   items,
   sessionId,
   onDiscard,
}: {
   items: VoiceChipItem[];
   sessionId: string;
   onDiscard: (recordingId: string) => void;
}) {
   return (
      <div className="flex flex-wrap items-center gap-1.5 px-1 pb-2" aria-label="Voice recordings">
         {items.map((v) => (
            <VoiceChip
               key={v.recordingId}
               item={v}
               sessionId={sessionId}
               onDiscard={() => onDiscard(v.recordingId)}
            />
         ))}
      </div>
   );
}
