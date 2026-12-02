import {
   type AttachmentInput,
   type PromptContext,
   type SessionApi,
   type ThreadStart,
   threadTitle,
} from "@harness/api";
import {
   type ChatState,
   clearDraft,
   composerKey,
   deliverPending,
   initialState,
   type PendingMessage,
   PromptBox,
   type PromptBoxHandle,
} from "@harness/frontend-kit";
import { ToggleGroup, ToggleGroupItem } from "@harness/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { elementName } from "../chat/selection";
import type { PinAnchor } from "../doc/schema";
import { makePin } from "../elements/pin";
import { newGestureKey, useBoard, useDoc } from "../view/board";
import { anchorLabel, nearbyAttachment, nearbyOf } from "./nearby";

/** The composer's key while no Thread exists yet: one draft at a time. */
const DRAFT_ID = "canvas-pin-draft";

type Source = Extract<ThreadStart, "fresh" | "fork">;

/**
 * The composer of a new side chat, beside its pin: Fresh (default) or Fork, and the nearby elements
 * as a removable context chip. The first message starts the Side Thread, then the pin goes on the
 * board (one undo step) with the Thread's id, and its chat opens. Escape closes it.
 */
export function PinComposer({
   api,
   main,
   anchor,
   onClose,
}: {
   api: SessionApi;
   /** The Main Thread's state: its slash commands and what the Agent accepts. */
   main: ChatState;
   anchor: PinAnchor;
   onClose: () => void;
}) {
   const board = useBoard();
   const doc = useDoc(board);
   const [source, setSource] = useState<Source>("fresh");
   const items = useMemo(() => nearbyOf(doc, anchor, board.sizes), [doc, anchor, board]);
   const [dropped, setDropped] = useState(false);
   const context = useMemo<PromptContext | undefined>(() => {
      if (dropped) return undefined;
      return {
         label: items.length ? `Context: ${items.length} nearby` : "Context: nothing nearby",
         detail: `${items.map((i) => `${i.why}: ${elementName(i.el)}`).join("\n")}${items.length ? "\n\n" : ""}Sent with the first message: where the pin is, and these elements with their text, bounds and arrows.`,
         get attachment() {
            const d = board.doc();
            return nearbyAttachment(d, anchor, nearbyOf(d, anchor, board.sizes));
         },
         onRemove: () => setDropped(true),
      };
   }, [items, dropped, anchor, board]);
   const state = useMemo(
      () => ({ ...initialState(), commands: main.commands, promptCaps: main.promptCaps }),
      [main.commands, main.promptCaps],
   );

   const prompt = useRef<PromptBoxHandle>(null);
   useEffect(() => prompt.current?.focus(), []);
   // Sent or closed: the draft goes (the next side chat starts empty).
   useEffect(() => () => clearDraft(composerKey(api.sessionId, DRAFT_ID)), [api.sessionId]);

   const send = async (text: string, attachments: AttachmentInput[], item: PendingMessage) => {
      const { thread_id } = await api.startSideThread({ source });
      const pin = makePin(
         board.doc(),
         anchor,
         thread_id,
         threadTitle(text) ?? "Side chat",
         board.sizes,
      );
      board.apply([{ op: "create", element: pin }], { undoKey: newGestureKey("pin") });
      board.openPin(pin.id);
      // The message shows in the pin's chat at once: starting the Agent (and forking) takes a while.
      await deliverPending(
         composerKey(api.sessionId, thread_id),
         item,
         0,
         () => api.prompt(text, attachments, thread_id),
         // Its row says it was not sent, with Retry.
         () => {},
      );
   };

   return (
      <section
         aria-label="New side chat"
         className="flex flex-col gap-2 rounded-xl border bg-background pt-2.5 text-foreground shadow-overlay [--background:var(--card)] dark:[--background:oklch(0.18_0_0)]"
         onKeyDown={(e) => {
            if (e.key !== "Escape" || prompt.current?.menuOpen()) return;
            e.stopPropagation();
            onClose();
         }}
      >
         <div className="flex items-center gap-2 px-3">
            <ToggleGroup
               type="single"
               aria-label="How the side chat starts"
               value={source}
               onValueChange={(v) => {
                  if (v) setSource(v as Source);
               }}
            >
               <ToggleGroupItem value="fresh" title="A new conversation: only the board context">
                  Fresh
               </ToggleGroupItem>
               <ToggleGroupItem value="fork" title="Starts with the Main Thread's conversation">
                  Fork
               </ToggleGroupItem>
            </ToggleGroup>
            <span className="truncate text-xs text-muted-foreground">
               {anchorLabel(doc, anchor)}
            </span>
         </div>
         <PromptBox
            ref={prompt}
            api={api}
            state={state}
            threadId={DRAFT_ID}
            context={context}
            onSend={send}
            onConfigChange={noop}
            contextRing={false}
         />
      </section>
   );
}

const noop = () => {};
