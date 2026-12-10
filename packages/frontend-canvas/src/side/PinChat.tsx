import type { SessionApi, ThreadInfo } from "@harness/api";
import {
   ScrollUnder,
   sendReplyToMain,
   TranscriptList,
   useThreadRows,
} from "@harness/frontend-kit/conversation";
import { PromptBox, type PromptBoxHandle } from "@harness/frontend-kit/prompt";
import { initialState, type ThreadState, threadState } from "@harness/frontend-kit/state";
import { COMPACT_STEPS_CLASS, CompactSteps } from "@harness/frontend-kit/toolDisplay";
import {
   Button,
   cn,
   DropdownMenu,
   DropdownMenuContent,
   DropdownMenuItem,
   DropdownMenuTrigger,
   Tooltip,
} from "@harness/ui";
import { Check, CornerDownLeft, Ellipsis, RotateCcw, Trash, X } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useBoard, useDoc } from "../board/board";
import { chatLayoutStore } from "../chat/layout";
import { useReceiptSlots } from "../chat/ReceiptRow";
import { CANVAS_VOICE } from "../chat/voice";
import type { PinElement } from "../doc/pin";
import { elementName } from "../doc/selection";
import { anchorLabel, nearbyOf } from "./nearby";
import { lastReply, type PinStatus, pinStatus } from "./pinState";

/** Nearby elements shown as chips before "+N". */
const CHIPS = 3;

const DOT: Record<PinStatus, string> = {
   working: "animate-pulse bg-sky-500",
   waiting: "bg-amber-500",
   resolved: "bg-muted-foreground/50",
   idle: "bg-amber-400",
};

/**
 * A pin's side chat: its Thread's transcript and prompt box in a card beside the pin, with where the
 * pin is and what is near it as chips. Resolve or Reopen the Thread, send its last reply to the Main
 * Thread's prompt box, or delete the pin (the Thread stays in the Session Log). The Thread's Turn
 * receipts show under their rows.
 */
export function PinChat({
   api,
   main,
   inert,
   pin,
   info,
   onClose,
}: {
   api: SessionApi;
   main: ThreadState;
   inert: boolean;
   pin: PinElement;
   info: ThreadInfo | undefined;
   onClose: () => void;
}) {
   const board = useBoard();
   const doc = useDoc(board);
   // Null before the Thread's first Event (it is starting), or while the Main Thread is not known.
   const own = threadState(main, pin.threadId);
   const found = own && own !== main ? own : null;
   const empty = useMemo(() => ({ ...initialState(), loaded: true, side: true }), []);
   const thread = found ?? empty;
   const { rows, subagents } = useThreadRows(thread.items);
   const slots = useReceiptSlots(pin.threadId, rows, found?.turnId ?? null);
   const status = pinStatus(found, info);
   const resolved = status === "resolved";
   const title = info?.title ?? (pin.title || "Side chat");
   const near = useMemo(
      () => nearbyOf(doc, pin.anchor, board.sizes).filter((i) => i.why !== "pinned"),
      [doc, pin.anchor, board],
   );
   const reply = lastReply(found);

   const prompt = useRef<PromptBoxHandle>(null);
   useEffect(() => prompt.current?.focus(), []);
   const [sentToMain, setSentToMain] = useState(false);
   useEffect(() => {
      if (!sentToMain) return;
      const t = setTimeout(() => setSentToMain(false), 1500);
      return () => clearTimeout(t);
   }, [sentToMain]);

   const resolve = (on: boolean) =>
      void api.resolveSideThread(pin.threadId, on).catch((e) => console.error("resolve failed", e));
   const sendToMain = () => {
      if (!reply || !sendReplyToMain(api.sessionId, reply)) return;
      // The Main prompt box shows it: open the Master Chat.
      const layout = chatLayoutStore(api.sessionId);
      if (layout.get().minimized) layout.set({ ...layout.get(), minimized: false });
      setSentToMain(true);
   };
   const remove = () => {
      board.apply([{ op: "delete", ids: [pin.id] }]);
      onClose();
   };

   return (
      <section
         aria-label={`Side chat: ${title}`}
         className="flex h-full flex-col rounded-xl border bg-background text-foreground shadow-overlay [--background:var(--card)] dark:[--background:oklch(0.18_0_0)]"
         onKeyDown={(e) => {
            if (e.key !== "Escape" || prompt.current?.menuOpen()) return;
            e.stopPropagation();
            onClose();
         }}
      >
         {/* Only what you act on stays fixed; where the pin is and what is near it scroll with the chat. */}
         <header className="flex h-9 shrink-0 items-center gap-2 border-b pr-1 pl-3.5">
            <span className={cn("size-2 shrink-0 rounded-full", DOT[status])} />
            <span
               className={cn("truncate text-sm font-medium", resolved && "text-muted-foreground")}
            >
               {title}
            </span>
            {sentToMain && (
               <span className="shrink-0 text-xs text-muted-foreground">Added to Main</span>
            )}
            <div className="ml-auto flex shrink-0 items-center">
               <Tooltip content={resolved ? "Reopen" : "Resolve"}>
                  <Button
                     variant="ghost"
                     size="icon"
                     aria-label={resolved ? "Reopen" : "Resolve"}
                     className="size-7 text-muted-foreground [&_svg]:size-4"
                     disabled={!found}
                     onClick={() => resolve(!resolved)}
                  >
                     {resolved ? <RotateCcw /> : <Check />}
                  </Button>
               </Tooltip>
               <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                     <Button
                        variant="ghost"
                        size="icon"
                        aria-label="More"
                        className="size-7 text-muted-foreground [&_svg]:size-4"
                     >
                        <Ellipsis />
                     </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-60">
                     <DropdownMenuItem
                        disabled={!reply}
                        className="flex-col items-start gap-0"
                        onSelect={sendToMain}
                     >
                        <span className="flex items-center gap-2">
                           <CornerDownLeft className="size-3.5" />
                           Send summary to Main
                        </span>
                        <span className="text-[11px] text-muted-foreground">
                           Adds the last reply to the Main Thread's prompt box
                        </span>
                     </DropdownMenuItem>
                     <DropdownMenuItem
                        className="text-destructive focus:text-destructive"
                        onSelect={remove}
                     >
                        <Trash />
                        Delete pin
                     </DropdownMenuItem>
                  </DropdownMenuContent>
               </DropdownMenu>
               <Tooltip content="Close" shortcut={["Esc"]}>
                  <Button
                     variant="ghost"
                     size="icon"
                     aria-label="Close side chat"
                     className="size-7 text-muted-foreground [&_svg]:size-4"
                     onClick={onClose}
                  >
                     <X />
                  </Button>
               </Tooltip>
            </div>
         </header>
         <div
            className={cn(
               "flex min-h-0 flex-1 flex-col overflow-hidden rounded-b-xl",
               COMPACT_STEPS_CLASS,
            )}
            inert={inert}
         >
            <CompactSteps value>
               <ScrollUnder
                  docked
                  bottom={
                     <PromptBox
                        ref={prompt}
                        api={api}
                        state={thread}
                        threadId={pin.threadId}
                        commands={thread.commands.length ? thread.commands : main.commands}
                        contextRing={false}
                        voice={CANVAS_VOICE}
                        tray
                     />
                  }
               >
                  {(inset) => (
                     <TranscriptList
                        api={api}
                        state={thread}
                        threadId={pin.threadId}
                        side
                        rows={rows}
                        subagents={subagents}
                        slots={slots}
                        // The canvas has no diff view yet.
                        onOpenDiff={noDiff}
                        empty={
                           found ? "Ask about this spot. The Main Thread never sees this." : null
                        }
                        inset={inset}
                        columnClassName="px-4"
                        lead={
                           <div className="flex flex-wrap items-center gap-1 text-[11px]">
                              <Chip strong>{anchorLabel(doc, pin.anchor)}</Chip>
                              {near.slice(0, CHIPS).map((i) => (
                                 <Chip key={i.el.id} title={i.why}>
                                    {elementName(i.el)}
                                 </Chip>
                              ))}
                              {near.length > CHIPS && <Chip>+{near.length - CHIPS}</Chip>}
                           </div>
                        }
                     />
                  )}
               </ScrollUnder>
            </CompactSteps>
         </div>
      </section>
   );
}

const noDiff = () => {};

function Chip({
   children,
   strong,
   title,
}: {
   children: ReactNode;
   strong?: boolean;
   title?: string;
}) {
   return (
      <span
         title={title}
         className={cn(
            "max-w-40 truncate rounded-full border px-2 py-px",
            strong ? "border-amber-400/50 bg-amber-400/10" : "text-muted-foreground",
         )}
      >
         {children}
      </span>
   );
}
