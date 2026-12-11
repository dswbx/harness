import {
   Button,
   Popover,
   PopoverContent,
   PopoverTrigger,
   ScrollArea,
   useCopied,
} from "@harness/ui";
import { Check, Copy, Mic, Trash2, X } from "lucide-react";
import { plural } from "../lib/plural";
import { Markdown } from "../markdown/Markdown";
import type { VoiceChipItem } from "./chips";
import { formatVoiceDuration } from "./model";

/** What "Copy debug reference" copies: enough for an agent to find the Voice Bundle. */
export const debugReference = (sessionId: string, recordingId: string) =>
   `session ${sessionId} · recording ${recordingId}`;

/** `Voice 0:10 · 12 words · 3 actions` (no action count from an item that has none). */
export function voiceChipLabel(item: VoiceChipItem): string {
   const parts = [`Voice ${formatVoiceDuration(item.durationMs)}`, plural(item.words, "word")];
   if (item.actions !== undefined) parts.push(plural(item.actions, "action"));
   return parts.join(" · ");
}

/**
 * A stopped Voice Recording in the prompt box (pattern of `ContextChip`): its length, word and action
 * counts. Its timeline goes with the next message: a click shows it as the Agent will get it, with
 * "Copy debug reference" and "Discard". X discards it too. The text it put in the box stays.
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
   const label = voiceChipLabel(item);
   return (
      <span className="flex min-w-0 max-w-full items-center gap-1 rounded-md border bg-muted py-1 pl-1.5 pr-1 text-xs">
         <Popover>
            <PopoverTrigger asChild>
               <button
                  type="button"
                  className="flex min-w-0 items-center gap-1.5 rounded-sm hover:text-foreground"
                  aria-label={`${label}: show timeline`}
               >
                  <Mic className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate tabular-nums">{label}</span>
               </button>
            </PopoverTrigger>
            <PopoverContent
               side="top"
               role="dialog"
               aria-label="Voice timeline"
               className="w-[420px] max-w-[calc(100vw-16px)] p-0"
            >
               <p className="select-none border-b px-3 py-2 text-xs text-muted-foreground">
                  What the Agent gets with your message
               </p>
               <ScrollArea
                  className="max-h-[min(22rem,calc(var(--radix-popover-content-available-height)-5.5rem))]"
                  viewportClassName="max-h-[inherit]"
               >
                  <div className="select-text px-3 py-2 text-sm">
                     {item.timeline?.trim() ? (
                        <Markdown breaks>{item.timeline}</Markdown>
                     ) : (
                        <p className="text-muted-foreground">No timeline.</p>
                     )}
                  </div>
               </ScrollArea>
               <div className="flex items-center gap-1 border-t px-2 py-1.5">
                  <Button
                     variant="ghost"
                     size="sm"
                     onClick={() => void copy(debugReference(sessionId, item.recordingId))}
                  >
                     {copied ? <Check /> : <Copy />} Copy debug reference
                  </Button>
                  <Button variant="ghost" size="sm" className="ml-auto" onClick={onDiscard}>
                     <Trash2 /> Discard
                  </Button>
               </div>
            </PopoverContent>
         </Popover>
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
