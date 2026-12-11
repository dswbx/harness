import { cn } from "@harness/ui";
import {
   Highlighter,
   type LucideIcon,
   MousePointer2,
   MousePointerClick,
   Move,
   Palette,
   PanelsTopLeft,
   Pencil,
   Plus,
   Pointer,
   Scaling,
   Spline,
   Trash2,
} from "lucide-react";
import { createContext, useContext, useLayoutEffect, useRef } from "react";
import { type LiveItem, liveItems, type VoiceModel } from "./model";
import { shortActionText } from "./VoiceChip";

/** The running recording of a prompt box, for its live text in the editor; null when none runs. */
export const VoiceLiveContext = createContext<VoiceModel | null>(null);

/** The icon of an action marker, by kind. */
function actionIcon(item: LiveItem & { type: "action" }): LucideIcon {
   const { kind, detail } = item.action;
   if (kind.startsWith("panel.")) return PanelsTopLeft;
   if (kind === "text.select" || (detail && typeof detail === "object" && "text" in detail))
      return Highlighter;
   switch (kind) {
      case "el.select":
      case "el.deselect":
         return MousePointer2;
      case "el.move":
      case "el.reorder":
         return Move;
      case "el.resize":
         return Scaling;
      case "el.edit":
      case "el.editing":
         return Pencil;
      case "el.color":
         return Palette;
      case "el.delete":
         return Trash2;
      case "el.create":
         return Plus;
      case "el.hover":
         return Pointer;
      case "el.connect":
         return Spline;
      default:
         return MousePointerClick;
   }
}

/**
 * The live text of a recording, inside the editor where the text will go at the stop (same font and
 * line height as the editor text). In order of time: final words solid, words still changing dimmed,
 * and the UI actions as small chips between them (short text; the hover shows what the Agent gets).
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
            {model.phase === "starting" ? "Starting the mic…" : "Listening… talk now."}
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
            <span key={it.type === "words" ? `w${it.utt}` : `a${i}:${it.action.t_ms}`}>
               {i > 0 && " "}
               {it.type === "words" ? (
                  <span className={it.final ? undefined : "text-muted-foreground/60"}>
                     {it.text}
                  </span>
               ) : (
                  <ActionMarker item={it} />
               )}
            </span>
         ))}
         <span ref={end} />
      </span>
   );
}

/** An action between the words: a small chip, its short text; the hover shows all of it. */
function ActionMarker({ item }: { item: LiveItem & { type: "action" } }) {
   const Icon = actionIcon(item);
   return (
      <span
         className="inline-flex h-4.5 max-w-60 select-none items-center gap-1 rounded-md bg-sky-500/10 px-1.5 align-[-3px] text-xs leading-none text-sky-700 dark:text-sky-300"
         title={item.text}
      >
         <Icon className="size-3 shrink-0" />
         <span className="truncate">{shortActionText(item.text, item.action.kind)}</span>
      </span>
   );
}
