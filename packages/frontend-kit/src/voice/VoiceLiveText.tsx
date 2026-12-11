import { ScrollArea } from "@harness/ui";
import {
   Crosshair,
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
import { useLayoutEffect, useRef } from "react";
import { type LiveItem, liveItems, type VoiceModel } from "./model";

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
 * Live text while recording, in order of time: final words solid, words still changing dimmed, and the UI
 * actions as small markers between them (worded as the Agent gets them). Above: the status and what the
 * sources say is active (a panel, a selection). At most 4 lines; it scrolls to the newest. Hints below.
 */
export function VoiceLiveText({ model }: { model: VoiceModel }) {
   const items = liveItems(model);
   const viewport = useRef<HTMLDivElement>(null);
   const lastKey = `${items.length}:${items.at(-1)?.text ?? ""}`;
   // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the last item changes.
   useLayoutEffect(() => {
      const v = viewport.current;
      if (v) v.scrollTop = v.scrollHeight;
   }, [lastKey]);
   const status =
      model.phase === "starting"
         ? "Starting the mic…"
         : model.phase === "stopping"
           ? "Finishing…"
           : "Listening… Esc cancels.";
   return (
      <div className="grid gap-0.5 px-1 pb-1.5" aria-label="Live text">
         <div className="flex min-w-0 select-none items-center gap-2 text-xs text-muted-foreground">
            <span className="shrink-0">{status}</span>
            {model.context && (
               <span
                  className="ml-auto flex min-w-0 items-center gap-1"
                  aria-label={`Active: ${model.context}`}
               >
                  <Crosshair className="size-3 shrink-0" />
                  <span className="truncate">{model.context}</span>
               </span>
            )}
         </div>
         <ScrollArea
            className="max-h-24"
            viewportClassName="max-h-[inherit]"
            viewportRef={viewport}
         >
            <p className="min-h-6 text-sm leading-6" aria-live="polite">
               {items.map((it) =>
                  it.type === "words" ? (
                     <span
                        key={`w${it.utt}`}
                        className={it.final ? undefined : "text-muted-foreground/60"}
                     >
                        {it.text}{" "}
                     </span>
                  ) : (
                     <ActionMarker
                        key={`a${it.action.t_ms}:${it.action.kind}:${it.action.target?.id ?? ""}`}
                        item={it}
                     />
                  ),
               )}
            </p>
         </ScrollArea>
         {model.silent && model.phase === "recording" && (
            <p className="text-xs text-amber-600 dark:text-amber-400">
               No sound from the mic. Check the input device in System Settings &gt; Sound.
            </p>
         )}
         {model.warning && <p className="text-xs text-muted-foreground">{model.warning}</p>}
      </div>
   );
}

function ActionMarker({ item }: { item: LiveItem & { type: "action" } }) {
   const Icon = actionIcon(item);
   return (
      <>
         <span
            className="inline-flex max-w-full items-center gap-1 rounded border bg-muted px-1.5 align-middle text-xs leading-5 text-muted-foreground"
            title={item.text}
         >
            <Icon className="size-3 shrink-0" />
            <span className="truncate">{item.text}</span>
         </span>{" "}
      </>
   );
}
