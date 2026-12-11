import { voiceActionIcon } from "./actionIcon";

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

/**
 * A UI action of a recording between the words of the prompt box (live, and after the stop): a small
 * blue chip with its short text; the hover shows the full text (as the Agent gets it, without ids).
 * A small margin after it stands in for a space: the chip has no text of its own.
 */
export function VoiceActionChip({ kind, text }: { kind: string | null | undefined; text: string }) {
   const Icon = voiceActionIcon(kind);
   return (
      <span
         className="mr-1 inline-flex h-4.5 max-w-60 select-none items-center gap-1 rounded-md bg-sky-500/10 px-1.5 align-[-3px] text-xs leading-none text-sky-700 dark:text-sky-300"
         title={text}
      >
         <Icon className="size-3 shrink-0" />
         <span className="truncate">{shortActionText(text, kind)}</span>
      </span>
   );
}
