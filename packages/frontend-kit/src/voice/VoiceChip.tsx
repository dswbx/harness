import type { VoiceTimelineItem } from "@harness/api";
import {
   Button,
   DropdownMenu,
   DropdownMenuContent,
   DropdownMenuItem,
   DropdownMenuTrigger,
   ScrollArea,
   Tooltip,
   useCopied,
} from "@harness/ui";
import { Copy, Mic, MoreHorizontal, Trash2, X } from "lucide-react";
import { plural } from "../lib/plural";
import { voiceActionIcon } from "./actionIcon";
import type { VoiceChipItem } from "./chips";
import { formatVoiceDuration } from "./model";

/** What "Copy debug reference" copies: enough for an agent to find the Voice Bundle. */
export const debugReference = (sessionId: string, recordingId: string) =>
   `session ${sessionId} · recording ${recordingId}`;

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

/**
 * A stopped Voice Recording in the prompt box, open (E): a header (length, words, actions), a menu
 * with "Copy debug reference", "Discard", then the timeline in order: what was said as dimmed quotes,
 * each action as a chip. The Agent gets every action. The text it put in the editor stays plain and
 * editable.
 */
export function VoiceStrip({
   item,
   sessionId,
   onDiscard,
}: {
   item: VoiceChipItem;
   sessionId: string;
   onDiscard: () => void;
}) {
   const [, copy] = useCopied();
   const rows = item.items ?? [];
   return (
      <div
         role="group"
         aria-label="Voice recording"
         className="mb-2 rounded-lg border bg-muted/40 px-2.5 py-1.5 text-xs"
      >
         <div className="flex select-none items-center gap-1.5">
            <Mic className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate tabular-nums">{voiceChipLabel(item)}</span>
            <div className="flex-1" />
            <DropdownMenu>
               <DropdownMenuTrigger asChild>
                  <Button
                     variant="ghost"
                     size="icon"
                     className="size-6"
                     aria-label="More voice actions"
                  >
                     <MoreHorizontal />
                  </Button>
               </DropdownMenuTrigger>
               <DropdownMenuContent align="end">
                  <DropdownMenuItem
                     onSelect={() => void copy(debugReference(sessionId, item.recordingId))}
                  >
                     <Copy /> Copy debug reference
                  </DropdownMenuItem>
               </DropdownMenuContent>
            </DropdownMenu>
            <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs" onClick={onDiscard}>
               <Trash2 /> Discard
            </Button>
         </div>
         {rows.length > 0 && (
            <ScrollArea className="mt-1 max-h-32" viewportClassName="max-h-[inherit]">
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

/** The folded strip: one line, a click opens the strip again; X discards. */
export function VoiceChip({
   item,
   onOpen,
   onDiscard,
}: {
   item: VoiceChipItem;
   onOpen: () => void;
   onDiscard: () => void;
}) {
   const label = voiceChipLabel(item);
   return (
      <span className="flex min-w-0 max-w-full select-none items-center gap-1 rounded-md border bg-muted py-1 pl-1.5 pr-1 text-xs">
         <button
            type="button"
            className="flex min-w-0 items-center gap-1.5 rounded-sm hover:text-foreground"
            aria-label={`${label}: show timeline`}
            onClick={onOpen}
         >
            <Mic className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate tabular-nums">{label}</span>
         </button>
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

/** The voice recordings of a prompt box: open strips, or folded chips while the user types. */
export function VoiceChips({
   items,
   sessionId,
   open,
   onOpen,
   onDiscard,
}: {
   items: VoiceChipItem[];
   sessionId: string;
   open: boolean;
   onOpen: () => void;
   onDiscard: (recordingId: string) => void;
}) {
   if (open)
      return (
         <div aria-label="Voice recordings">
            {items.map((v) => (
               <VoiceStrip
                  key={v.recordingId}
                  item={v}
                  sessionId={sessionId}
                  onDiscard={() => onDiscard(v.recordingId)}
               />
            ))}
         </div>
      );
   return (
      <div className="flex flex-wrap items-center gap-1.5 px-1 pb-2" aria-label="Voice recordings">
         {items.map((v) => (
            <VoiceChip
               key={v.recordingId}
               item={v}
               onOpen={onOpen}
               onDiscard={() => onDiscard(v.recordingId)}
            />
         ))}
      </div>
   );
}
