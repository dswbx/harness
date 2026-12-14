import { cn } from "@harness/ui";
import { createContext, useContext, useLayoutEffect, useRef } from "react";
import { VoiceActionChip } from "./ActionChip";
import { liveItems, type VoiceModel } from "./model";

/** The running recording of a prompt box, for its live text in the editor; null when none runs. */
export const VoiceLiveContext = createContext<VoiceModel | null>(null);

/**
 * The live text of a recording, inside the editor where the text will go at the stop (same font and
 * line height as the editor text). In order of time: final words solid, words still changing dimmed,
 * and the UI actions as small chips between them, where the stop puts them too (short text; the hover
 * shows what the Agent gets). A space goes between words, and before a chip; the chip's margin after it.
 * `space`: a space before it (it would touch a word). `underline`: the editor had text before, so the
 * spoken part has a dashed underline. With no words yet and no text before, it shows the placeholder.
 */
export function VoiceLiveText({ space, underline }: { space: boolean; underline: boolean }) {
   const model = useContext(VoiceLiveContext);
   const end = useRef<HTMLSpanElement>(null);
   const items = model ? liveItems(model) : [];
   const lastKey = `${items.length}:${items.at(-1)?.text ?? ""}`;
   // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the last item changes.
   useLayoutEffect(() => {
      end.current?.scrollIntoView?.({ block: "nearest" });
   }, [lastKey]);
   if (!model) return null;
   if (items.length === 0)
      return underline ? null : (
         <span className="select-none text-muted-foreground/50">
            {model.phase === "starting" || !model.micLive
               ? "Starting the mic…"
               : "Listening… talk now."}
         </span>
      );
   return (
      <span
         aria-label="Live text"
         aria-live="polite"
         className={cn(underline && "border-b border-dashed border-muted-foreground/50")}
      >
         {space && " "}
         {items.map((it, i) => (
            <span key={it.type === "words" ? `w${it.utt}:${i}` : `a${i}:${it.action.t_ms}`}>
               {items[i - 1]?.type === "words" && " "}
               {it.type === "words" ? (
                  <span className={it.final ? undefined : "text-muted-foreground/60"}>
                     {it.text}
                  </span>
               ) : (
                  <VoiceActionChip kind={it.action.kind} text={it.text} />
               )}
            </span>
         ))}
         <span ref={end} />
      </span>
   );
}
