import { contextInstructions, type SessionApi, type VoiceTurnTimeline } from "@harness/api";
import { Button, cn, Dialog, DialogContent, DialogTitle, ScrollArea, Tooltip } from "@harness/ui";
import { Info, Pencil } from "lucide-react";
import { useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { OpenInstructions } from "../../lib/OpenInstructions";
import { OpenSession } from "../../lib/OpenSession";
import { Markdown } from "../../markdown/Markdown";
import { CommentChips } from "../../review/CommentChip";
import { parseReviewComments } from "../../review/reviewComments";
import type { Item } from "../../state/reducer";
import { SubSessionReportStep } from "../../toolDisplay/SubSessionReport";
import { MessageFooter } from "../MessageFooter";
import { UserAttachments } from "./Attachments";
import { VOICE_TIMELINE_FILE, VoiceCard } from "./VoiceCard";

/**
 * A sent prompt's bubble: its review comments as chips (like the prompt box), then the typed text, then a
 * voice card per Voice Recording it carried.
 */
export function UserText({
   text,
   fromSession,
   itemId,
   voice,
}: {
   text: string;
   fromSession?: boolean;
   /** The prompt's item: a click on the bubble can name it (voice actions, `data-item-id`). */
   itemId?: string;
   voice?: VoiceTurnTimeline[];
}) {
   const p = useMemo(() => parseReviewComments(text), [text]);
   return (
      <div
         {...(itemId && { "data-item-id": itemId, "data-item-role": "user" })}
         className={cn(
            "max-w-[80%] rounded-2xl border bg-card px-4.5 dark:border-transparent py-2.5 text-card-foreground",
            // Sent by another Session's Agent: a blue tint tells it apart from the user's own.
            fromSession && "border-sky-500/30 bg-sky-500/10 dark:border-sky-500/30",
         )}
      >
         {p.comments.length > 0 && (
            <CommentChips comments={p.comments} className={p.text ? "pb-1.5" : undefined} />
         )}
         {p.text && <Collapsible>{p.text}</Collapsible>}
         {voice?.map((v) => (
            <VoiceCard key={v.recording_id} voice={v} />
         ))}
      </div>
   );
}

/** Collapsed height of a long prompt (px), and how tall it must be before it collapses (so a prompt just over doesn't hide one line). */
const COLLAPSED = 168;
const COLLAPSE_OVER = 260;

/** A long prompt's text, clamped with a fade and "Show more" until expanded. */
function Collapsible({ children }: { children: string }) {
   const ref = useRef<HTMLDivElement>(null);
   const [long, setLong] = useState(false);
   const [open, setOpen] = useState(false);
   useLayoutEffect(() => {
      const el = ref.current;
      if (!el) return;
      const measure = () => setLong(el.scrollHeight > COLLAPSE_OVER);
      measure();
      if (typeof ResizeObserver === "undefined") return;
      const ro = new ResizeObserver(measure);
      // The inner content: its height changes with the bubble's width, the clamp's doesn't.
      if (el.firstElementChild) ro.observe(el.firstElementChild);
      return () => ro.disconnect();
   }, []);
   const clamped = long && !open;
   return (
      <>
         <div
            ref={ref}
            className="overflow-hidden"
            style={
               clamped
                  ? {
                       maxHeight: COLLAPSED,
                       maskImage: "linear-gradient(to bottom, black 60%, transparent)",
                    }
                  : undefined
            }
         >
            <Markdown breaks>{children}</Markdown>
         </div>
         {long && (
            <button
               type="button"
               onClick={() => setOpen((o) => !o)}
               className="mt-1.5 text-ui-sm font-medium text-muted-foreground hover:text-foreground"
            >
               {open ? "Show less" : "Show more"}
            </button>
         )}
      </>
   );
}

/** "from <Session>" above a prompt another Session's Agent sent: a link when the host can open Sessions. */
function FromSession({
   from,
}: {
   from: { sessionId: string; title: string; subSession: boolean };
}) {
   const open = useContext(OpenSession);
   const title = from.title || "another session";
   return (
      <div className="mb-1 text-ui-sm text-muted-foreground">
         {from.subSession ? "from sub session" : "from"}{" "}
         {open ? (
            <button
               type="button"
               onClick={() => open(from.sessionId)}
               className="text-sky-600 hover:underline dark:text-sky-400"
            >
               {title}
            </button>
         ) : (
            title
         )}
      </div>
   );
}

/** What the core sent the Agent before this message (`<harness_context>`), on request. */
function HarnessContext({ text }: { text: string }) {
   const [open, setOpen] = useState(false);
   const body = text.replace(/^<harness_context>\n?/, "").replace(/\n?<\/harness_context>$/, "");
   const openInstructions = useContext(OpenInstructions);
   const instructions = useMemo(
      () => (openInstructions ? contextInstructions(text) : []),
      [openInstructions, text],
   );
   return (
      <>
         <Tooltip content="Context the Harness sent the Agent with this message">
            <button
               type="button"
               onClick={() => setOpen(true)}
               className="flex h-6 items-center gap-1 rounded px-1.5 hover:bg-accent hover:text-accent-foreground"
            >
               <Info className="size-3.5" /> Harness context
            </button>
         </Tooltip>
         <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent className="max-w-2xl">
               <DialogTitle>Harness context</DialogTitle>
               <p className="text-xs text-muted-foreground">
                  Sent to the Agent before this message, inside a {"<harness_context>"} block.
               </p>
               <ScrollArea
                  className="max-h-[60vh] rounded-md bg-muted"
                  viewportClassName="max-h-[inherit]"
               >
                  <Markdown className="p-3 text-sm">{body}</Markdown>
               </ScrollArea>
               {openInstructions && instructions.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                     {instructions.map((i) => (
                        <Button
                           key={i.name}
                           variant="outline"
                           size="sm"
                           onClick={() => {
                              setOpen(false);
                              openInstructions(i.scope);
                           }}
                        >
                           <Pencil /> Edit {i.name} instructions
                        </Button>
                     ))}
                  </div>
               )}
            </DialogContent>
         </Dialog>
      </>
   );
}

/** A user row: a prompt another Session's Agent sent, or the user's own, or the reports of Sub Sessions. */
export function UserMessage({
   item,
   api,
}: {
   item: Extract<Item, { type: "user" }>;
   api: SessionApi;
}) {
   if (item.from?.reports.length)
      return (
         <div className="flex flex-col gap-1.5">
            {item.from.reports.map((r, i) => (
               <SubSessionReportStep key={i} report={r} />
            ))}
         </div>
      );
   // A message with voice cards hides their timeline files (the Agent still got them); an older one shows them.
   const voice = item.voice ?? [];
   const files = voice.length
      ? item.attachments.filter((a) => a.name !== VOICE_TIMELINE_FILE)
      : item.attachments;
   return (
      <div className="group flex flex-col items-end">
         {files.length > 0 && <UserAttachments api={api} items={files} />}
         {item.from && <FromSession from={item.from} />}
         {(item.text || voice.length > 0) && (
            <UserText text={item.text} fromSession={!!item.from} itemId={item.id} voice={voice} />
         )}
         <MessageFooter text={item.text} ts={item.ts} align="end">
            {item.context && <HarnessContext text={item.context} />}
         </MessageFooter>
      </div>
   );
}
