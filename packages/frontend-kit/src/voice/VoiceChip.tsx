import type { VoiceTimelineItem } from "@harness/api";
import { Button, Popover, PopoverContent, PopoverTrigger, ScrollArea, Tooltip } from "@harness/ui";
import { Mic, Trash2, X } from "lucide-react";
import { plural } from "../lib/plural";
import { voiceActionIcon } from "./actionIcon";
import type { VoiceChipItem } from "./chips";
import { formatVoiceDuration } from "./model";

/** Words of a recording: those of its timeline when it has one (fillers left out). */
const wordsOf = (item: VoiceChipItem) =>
   item.items?.length
      ? item.items
           .filter((i) => i.kind === "speech")
           .reduce((n, i) => n + i.text.split(/\s+/).filter(Boolean).length, 0)
      : item.words;

/** Actions of a recording: those of its timeline when it has one. */
const actionsOf = (item: VoiceChipItem) =>
   item.items?.length ? item.items.filter((i) => i.kind === "action").length : (item.actions ?? 0);

/** `Voice 0:10 · 12 words · 3 actions`. No action count from an item that has none. */
export function voiceChipLabel(item: VoiceChipItem): string {
   const parts = [`Voice ${formatVoiceDuration(item.durationMs)}`, plural(wordsOf(item), "word")];
   if (item.actions !== undefined || item.items?.length)
      parts.push(plural(actionsOf(item), "action"));
   return parts.join(" · ");
}

/**
 * The chip text of an action: what was done and to what kind of thing (`selected rect`), without
 * the label and details, which the hover shows. Panel actions keep their names: short, and the
 * point of the action.
 */
export function shortActionText(text: string, kind?: string | null): string {
   if (kind?.startsWith("panel.")) return text;
   const cut = text.indexOf('"');
   return cut > 0 ? text.slice(0, cut).trim() : text;
}

/** An action of the timeline: a blue chip with the short text; the hover shows all of it. */
function ActionChip({ item }: { item: VoiceTimelineItem }) {
   const Icon = voiceActionIcon(item.action_kind);
   return (
      <span className="inline-flex max-w-full select-none items-center gap-1 rounded-md border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-sky-700 dark:text-sky-300">
         <Icon className="size-3 shrink-0" />
         <Tooltip content={item.text}>
            <span className="truncate">{shortActionText(item.text, item.action_kind)}</span>
         </Tooltip>
      </span>
   );
}

/** `0:08 · 2 actions` (no actions: `0:08 · 9 words`): the footer chip, short. */
export function voiceChipShort(item: VoiceChipItem): string {
   const actions = actionsOf(item);
   return [
      formatVoiceDuration(item.durationMs),
      actions > 0 ? plural(actions, "action") : plural(wordsOf(item), "word"),
   ].join(" · ");
}

/**
 * A stopped Voice Recording: a header (length, words, actions), "Discard", then the timeline in order:
 * what was said as dimmed quotes, each action as a chip. The Agent gets every action.
 */
export function VoiceTimeline({ item, onDiscard }: { item: VoiceChipItem; onDiscard: () => void }) {
   const rows = item.items ?? [];
   return (
      <div role="group" aria-label="Voice recording" className="grid gap-1 text-xs">
         <div className="flex select-none items-center gap-1.5">
            <Mic className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate tabular-nums">{voiceChipLabel(item)}</span>
            <div className="flex-1" />
            <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs" onClick={onDiscard}>
               <Trash2 /> Discard
            </Button>
         </div>
         {rows.length > 0 && (
            <ScrollArea
               className="max-h-[min(12rem,calc(var(--radix-popover-content-available-height,16rem)-3rem))]"
               viewportClassName="max-h-[inherit]"
            >
               <div
                  aria-label="Voice timeline"
                  className="flex flex-wrap items-center gap-x-1.5 gap-y-1 leading-5"
               >
                  {rows.map((r) =>
                     r.kind === "action" && r.action != null ? (
                        <ActionChip key={`a${r.action}`} item={r} />
                     ) : (
                        <span
                           key={`s${r.t_ms}-${r.text}`}
                           className="select-text text-muted-foreground"
                        >
                           “{r.text}”
                        </span>
                     ),
                  )}
               </div>
            </ScrollArea>
         )}
      </div>
   );
}

/**
 * A stopped Voice Recording in the prompt box footer, next to the mic: its length and actions. A click
 * shows its timeline in a popover; X discards it. The text it put in the editor stays plain and editable.
 */
export function VoiceChip({ item, onDiscard }: { item: VoiceChipItem; onDiscard: () => void }) {
   const label = voiceChipShort(item);
   return (
      <span className="flex h-6 min-w-0 shrink select-none items-center gap-0.5 rounded-md border bg-muted pl-1.5 pr-0.5 text-xs">
         <Popover>
            <PopoverTrigger asChild>
               <button
                  type="button"
                  className="flex min-w-0 items-center gap-1 rounded-sm text-muted-foreground hover:text-foreground"
                  aria-label={`${voiceChipLabel(item)}: show timeline`}
               >
                  <Mic className="size-3.5 shrink-0" />
                  <span className="truncate tabular-nums">{label}</span>
               </button>
            </PopoverTrigger>
            <PopoverContent side="top" className="w-80 max-w-[calc(100vw-1rem)] p-2">
               <VoiceTimeline item={item} onDiscard={onDiscard} />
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
