import {
   type AttachmentInput,
   type PromptContext,
   type SessionApi,
   type ThreadStart,
   threadTitle,
} from "@harness/api";
import {
   clearDraft,
   type PendingMessage,
   PromptBox,
   type PromptBoxHandle,
   startSideThreadWith,
} from "@harness/frontend-kit/prompt";
import { composerKey } from "@harness/frontend-kit/review";
import { groupConfigOptions, initialState, type ThreadState } from "@harness/frontend-kit/state";
import { ToggleGroup, ToggleGroupItem } from "@harness/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { newGestureKey, useBoard, useDoc } from "../board/board";
import { CANVAS_VOICE } from "../chat/voice";
import { makePin } from "../doc/pin";
import type { PinAnchor } from "../doc/schema";
import { elementName } from "../doc/selection";
import { anchorLabel, nearbyAttachment, nearbyOf } from "./nearby";

/** The composer's key while no Thread exists yet: one draft at a time. */
const DRAFT_ID = "canvas-pin-draft";

type Source = Extract<ThreadStart, "fresh" | "fork">;

/**
 * The composer of a new side chat, beside its pin: Fresh (default) or Fork, its mode, and the nearby elements
 * as a removable context chip. The first message starts the Side Thread, then the pin goes on the
 * board (one undo step) with the Thread's id, and its chat opens. Escape closes it.
 */
export function PinComposer({
   api,
   main,
   anchor,
   space = null,
   onClose,
}: {
   api: SessionApi;
   /** The Main Thread's state: its slash commands and what the Agent accepts. */
   main: ThreadState;
   anchor: PinAnchor;
   /** The subcanvas it is started in (null: the board). */
   space?: string | null;
   onClose: () => void;
}) {
   const board = useBoard();
   const doc = useDoc(board);
   const [source, setSource] = useState<Source>("fresh");
   const items = useMemo(
      () => nearbyOf(doc, anchor, board.sizes, space),
      [doc, anchor, board, space],
   );
   const [dropped, setDropped] = useState(false);
   const context = useMemo<PromptContext | undefined>(() => {
      if (dropped) return undefined;
      return {
         label: items.length ? `Context: ${items.length} nearby` : "Context: nothing nearby",
         detail: `${items.map((i) => `${i.why}: ${elementName(i.el)}`).join("\n")}${items.length ? "\n\n" : ""}Sent with the first message: where the pin is, and these elements with their text, bounds and arrows.`,
         get attachment() {
            const d = board.doc();
            return nearbyAttachment(d, anchor, nearbyOf(d, anchor, board.sizes, space), space);
         },
         onRemove: () => setDropped(true),
      };
   }, [items, dropped, anchor, board, space]);
   // The mode is picked here before the first message, as in the chat's new side chat (SideDraft).
   const [picked, setPicked] = useState<string | null>(null);
   const mainMode = useMemo(
      () => groupConfigOptions(main.configOptions).mode,
      [main.configOptions],
   );
   const mode = mainMode ? (picked ?? main.sideMode ?? mainMode.currentValue) : undefined;
   const state = useMemo(
      () => ({
         ...initialState(),
         commands: main.commands,
         promptCaps: main.promptCaps,
         configOptions: mainMode && mode ? [{ ...mainMode, currentValue: mode }] : [],
      }),
      [main.commands, main.promptCaps, mainMode, mode],
   );

   const prompt = useRef<PromptBoxHandle>(null);
   useEffect(() => prompt.current?.focus(), []);
   // Sent or closed: the draft goes (the next side chat starts empty).
   useEffect(() => () => clearDraft(composerKey(api.sessionId, DRAFT_ID)), [api.sessionId]);

   const send = async (text: string, attachments: AttachmentInput[], item: PendingMessage) => {
      const { threadId, sent } = await startSideThreadWith(
         api,
         { source, ...(mode && { mode }) },
         text,
         attachments,
         item,
      );
      const pin = makePin(
         board.doc(),
         anchor,
         threadId,
         threadTitle(text) ?? "Side chat",
         board.sizes,
         space,
      );
      board.apply([{ op: "create", element: pin }], { undoKey: newGestureKey("pin") });
      board.openPin(pin.id);
      await sent;
   };

   return (
      <section
         aria-label="New side chat"
         className="flex flex-col gap-2 overflow-hidden rounded-xl border bg-background pt-2.5 text-foreground shadow-overlay [--background:var(--card)] dark:[--background:oklch(0.18_0_0)]"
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
            onConfigChange={(_, value) => setPicked(value)}
            contextRing={false}
            voice={CANVAS_VOICE}
            tray
         />
      </section>
   );
}
