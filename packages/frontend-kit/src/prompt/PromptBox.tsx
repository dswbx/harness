import type {
   AgentSwitch,
   AttachmentInput,
   PromptContext,
   SessionApi,
   SlashCommand,
} from "@harness/api";
import { errText, issueContextAttachment } from "@harness/api";
import { cn, Tooltip } from "@harness/ui";
import { Paperclip } from "lucide-react";
import { type Ref, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { RecoveryCard } from "../interaction/RecoveryCard";
import { IssueContextChip, useContextIssues } from "../issueRefs/IssueContextChip";
import { useIssueRefs } from "../issueRefs/issueRefs";
import { CommentChips } from "../review/CommentChip";
import {
   composerKey,
   getQuotes,
   lineCommentIds,
   lineToReview,
   migrateStoredLineComments,
   removeReviewComment,
   setQuotes,
   useQuotes,
} from "../review/reviewComments";
import type { ReviewComment } from "../state/reviewCommentText";
import { type QuoteComment, withReviewComments } from "../state/reviewCommentText";
import type { PromptThreadState } from "../state/types";
import { VoiceLiveContext } from "../voice/VoiceLiveText";
import { ConfigBar, type MenuSide } from "./ConfigBar";
import { AttachmentChips } from "./chips/AttachmentChips";
import { ContextChip } from "./chips/ContextChip";
import { btwQuestion } from "./commands";
import { BackgroundJobs } from "./footer/BackgroundJobs";
import { ContextRing } from "./footer/ContextRing";
import { SendStopButton } from "./footer/SendStopButton";
import { PromptEditor, type PromptEditorHandle } from "./PromptEditor";
import { IssueMenuPopup, PrMenuPopup } from "./PromptMenu";
import { type PendingMessage, updatePendingMessages } from "./pendingMessages";
import { registerKeyBox } from "./promptKeys";
import { lineCount } from "./promptMarkdown";
import { SlashMenu } from "./SlashMenu";
import { useAttachments } from "./useAttachments";
import { useDraft } from "./useDraft";
import { usePendingActions } from "./usePendingActions";
import { usePendingSend } from "./usePendingSend";
import { usePromptMenus } from "./usePromptMenus";
import { type PromptVoice, usePromptVoice } from "./usePromptVoice";

/** Box content width (px) under which the footer's option pickers collapse into one menu. */
const NARROW_BOX = 460;

const isQuote = (c: ReviewComment): c is QuoteComment => c.kind === "quote";

export type PromptBoxHandle = {
   focus(): void;
   /** Whether its "/" or "#" menu is open (Escape closes that menu first). */
   menuOpen(): boolean;
};

/**
 * The prompt box of the Main Thread, or of a Side Thread (`threadId`). Comments and quotes waiting in it are
 * kept per Thread. In the Main Thread, `/btw <question>` goes to `onSideThread` instead of being sent.
 */
export function PromptBox({
   api,
   state,
   threadId = null,
   onSideThread,
   onSend,
   onConfigChange,
   agentSwitch,
   elevated = false,
   menuSide = "top",
   context,
   commands = state.commands,
   contextRing = true,
   tray = false,
   voice,
   ref: handle,
}: {
   api: SessionApi;
   /** The Thread's state, as far as the box reads it. */
   state: PromptThreadState;
   threadId?: string | null;
   /**
    * Starts a Side Thread and sends it `text` (Main Thread only). `item` is the message to show as pending in
    * that Thread once it started; a rejection means it did not start (the prompt box gets the message back).
    */
   onSideThread?: (
      text: string,
      attachments: AttachmentInput[],
      item: PendingMessage,
   ) => Promise<void>;
   /** Sends instead of `api.prompt` (a Side Thread not started yet), like `onSideThread`. */
   onSend?: (text: string, attachments: AttachmentInput[], item: PendingMessage) => Promise<void>;
   /** A config change stays local instead of `api.setConfigOption` (a Side Thread not started yet). */
   onConfigChange?: (id: string, value: string) => void;
   /** Quick overlay: an Agent > model menu in the footer (other Agents disabled once `locked`). */
   agentSwitch?: AgentSwitch;
   /** Floats over other apps (Quick overlay): the overlay's shadow. */
   elevated?: boolean;
   /** Where its menus open (below: the Quick overlay's draft, which has room only below). */
   menuSide?: MenuSide;
   /** Quick overlay: a removable context chip; each message sends its attachment while it shows. */
   context?: PromptContext;
   /** The slash commands offered (default `state.commands`; a Side Thread falls back to the Main Thread's). */
   commands?: SlashCommand[];
   /** False: no context ring in the footer (an Inline Thread's popover). */
   contextRing?: boolean;
   /**
    * The footer of a floating chat window (Master Chat, side chat, Quick overlay, inline chat): full
    * width, a top border and a slightly raised surface, no box of its own. Put it under the list
    * (`ScrollUnder` with `docked`), not over it: the tray is opaque.
    */
   tray?: boolean;
   /**
    * Voice input (ADR 0047): a mic next to the paperclip, shown while voice input is ready. Only in an
    * existing Session (not the new-session composer or the Quick overlay).
    */
   voice?: PromptVoice;
   ref?: Ref<PromptBoxHandle>;
}) {
   const [text, setText] = useState("");
   const [lines, setLines] = useState(0);
   const [overflow, setOverflow] = useState(false);
   const ref = useRef<PromptEditorHandle>(null);
   const menuOpen = useRef(false);
   useImperativeHandle(
      handle,
      () => ({ focus: () => ref.current?.focus(), menuOpen: () => menuOpen.current }),
      [],
   );
   const key = composerKey(api.sessionId, threadId);
   const saveDraft = useDraft(key, ref);
   const running = state.turnId !== null;
   const stop = () => {
      setError(null);
      api.cancel(threadId).catch((err) => setError(errText(err)));
   };
   // Stop turn and Focus prompt box (rebindable): read through a ref, registered once.
   const keyRef = useRef({ running, stop });
   keyRef.current = { running, stop };
   const isMain = threadId === null;
   useEffect(
      () =>
         registerKeyBox({
            el: () => boxRef.current,
            main: isMain,
            running: () => keyRef.current.running,
            stop: () => keyRef.current.stop(),
            focus: () => ref.current?.focus(),
         }),
      [isMain],
   );
   const {
      open,
      count,
      index,
      used,
      refs,
      setSel,
      pick,
      pickPr,
      pickIssue,
      onMenuKey,
      onToken,
      onTextChange,
      onUnchip,
   } = usePromptMenus({
      text,
      commands,
      threadId,
      onSideThread,
      editor: ref,
   });
   menuOpen.current = count > 0;
   const pct = state.usage
      ? Math.min(100, Math.round((state.usage.used / state.usage.size) * 100))
      : null;

   const [error, setError] = useState<string | null>(null);
   const readOnly = state.readOnly;
   const userCount = useMemo(
      () => state.items.filter((i) => i.type === "user").length,
      [state.items],
   );
   const promptOf = (p: PendingMessage) =>
      api.prompt(p.prompt, p.inputs, threadId, lineCommentIds(p.comments), p.voice ?? []);
   const { pending, failed, sending, deliver, retry } = usePendingSend({
      key,
      userCount,
      send: promptOf,
      onError: setError,
   });
   // What waits in the box: quotes (stored here) and, in the Main Thread only, the core's pending line comments
   // (ADR 0027), minus those a message still on its way holds.
   const quotes = useQuotes(key);
   const lineChips = useMemo(() => {
      if (threadId) return [];
      const held = new Set(pending.flatMap((p) => lineCommentIds(p.comments)));
      return state.lineComments
         .filter((c) => c.status === "pending" && !held.has(c.id))
         .map(lineToReview);
   }, [threadId, pending, state.lineComments]);
   const comments = useMemo(() => [...lineChips, ...quotes], [lineChips, quotes]);
   // Line comments an earlier version kept in this Frontend's storage move into the core, once.
   useEffect(() => {
      if (!threadId) void migrateStoredLineComments(api);
   }, [api, threadId]);
   // Width of the box itself (not the window): a side panel or narrow column collapses the option pickers.
   const [narrow, setNarrow] = useState(false);
   const boxRef = useRef<HTMLDivElement>(null);
   useEffect(() => {
      const el = boxRef.current;
      if (!el) return;
      const ro = new ResizeObserver(([e]) => e && setNarrow(e.contentRect.width < NARROW_BOX));
      ro.observe(el);
      return () => ro.disconnect();
   }, []);
   const { attachments, setAttachments, dragging, fileInput, attach, boxHandlers, inputProps } =
      useAttachments({
         key,
         api,
         caps: state.promptCaps,
         boxRef,
         main: threadId === null,
         setError,
      });
   const speech = usePromptVoice({
      api,
      key,
      // A Thread not started yet (`onSend`) has no id the core knows: the recording belongs to the Main Thread.
      threadId: onSend ? null : threadId,
      voice,
      editor: ref,
      boxRef,
      readOnly,
      setError,
   });

   // The issue chips' details go along as `linear-issues.md` (Settings › Integrations), unless the user removed that chip.
   const [issueKeys, setIssueKeys] = useState<string[]>([]);
   const contextIssues = useContextIssues(useIssueRefs(), issueKeys);
   const [dropIssueContext, setDropIssueContext] = useState(false);
   const issueContext = dropIssueContext ? [] : contextIssues;

   // Restore uses the exact pre-send editor state, not the sent Markdown (re-parsing could turn literal `*x*` into formatting).
   const send = () => {
      const ed = ref.current;
      const t = ed?.getMarkdown().trim() ?? "";
      const sentQuotes = getQuotes(key);
      const sent = [...lineChips, ...sentQuotes];
      const files = attachments;
      // A running recording puts its text in the editor first: sending waits for it.
      if (!ed || (!t && sent.length === 0 && files.length === 0) || readOnly || speech.active)
         return;
      const snap = ed.snapshot();
      // Our `/btw <question>` wins over an Agent command of the same name (Claude Code has one).
      const btw = threadId || !onSideThread ? null : btwQuestion(t);
      // Voice recordings go with the message, taken before the box empties (that would discard them). A
      // `/btw` question does not take them: the emptied box discards them, as their words left it.
      const spoken = btw ? [] : speech.take();
      ed.clear();
      setQuotes(key, []);
      setAttachments([]);
      setDropIssueContext(false);
      setError(null);
      // The window context goes as an attachment: the message stays as typed.
      const inputs = [
         ...files.map((a) => a.input),
         ...(context ? [context.attachment] : []),
         ...(issueContext.length ? [issueContextAttachment(issueContext)] : []),
      ];
      const prompt = btw ? withReviewComments(btw, sent) : withReviewComments(t, sent);
      const item: PendingMessage = {
         id: crypto.randomUUID(),
         prompt,
         inputs,
         files,
         comments: sent,
         ...(spoken.length > 0 && { voice: spoken }),
         snap,
         status: "sending",
         base: 0,
      };
      if (!btw && !onSend) {
         void deliver(item, () => promptOf(item));
         return;
      }
      (btw && onSideThread
         ? onSideThread(prompt, inputs, item)
         : (onSend as NonNullable<typeof onSend>)(prompt, inputs, item)
      ).catch((err) => {
         setError(errText(err));
         ref.current?.restore(snap);
         setAttachments((cur) => [...files, ...cur]);
         speech.restore(spoken);
         // Put the quotes back ahead of any added since; the line comments are still pending in the core.
         setQuotes(key, [...sentQuotes, ...getQuotes(key)]);
      });
   };
   const editPending = (item: PendingMessage) => {
      const ed = ref.current;
      if (!ed || speech.active) return;
      if (ed.getMarkdown().trim()) {
         setError("Clear the prompt box to edit this message.");
         return;
      }
      setError(null);
      ed.restore(item.snap);
      setAttachments((cur) => [...item.files, ...cur]);
      speech.restore(item.voice);
      setQuotes(key, [...item.comments.filter(isQuote), ...getQuotes(key)]);
      updatePendingMessages(key, (cur) => cur.filter((p) => p.id !== item.id));
   };
   usePendingActions(key, { retry: () => void retry(), edit: editPending });
   const continueWithSummary = async () => {
      const [first, ...rest] = failed;
      if (first) {
         setError(null);
         const ok = await deliver(first, () =>
            api.continueWithSummary(first.prompt, threadId, first.inputs),
         );
         if (!ok) return;
         for (const p of rest) {
            if (!(await deliver(p, () => promptOf(p)))) return;
         }
         return;
      }
      const ed = ref.current;
      const t = ed?.getMarkdown().trim() ?? "";
      const snap = ed?.snapshot();
      ed?.clear();
      setError(null);
      api.continueWithSummary(t || null, threadId).catch((err) => {
         setError(errText(err));
         if (t && snap) ref.current?.restore(snap);
      });
   };

   return (
      <div className={tray ? "relative w-full" : "relative mx-auto w-full max-w-3xl px-6 pb-3.5"}>
         {open?.kind === "slash" && (
            <SlashMenu
               items={open.items}
               index={index}
               side={menuSide}
               onHover={setSel}
               onPick={pick}
            />
         )}
         {open?.kind === "pr" && refs && (
            <PrMenuPopup
               menu={open.menu}
               refs={refs}
               sel={index}
               side={menuSide}
               onSelect={setSel}
               onPick={pickPr}
            />
         )}
         {open?.kind === "issue" && (
            <IssueMenuPopup
               menu={open.menu}
               sel={index}
               side={menuSide}
               onSelect={setSel}
               onPick={pickIssue}
            />
         )}
         <div className={tray ? "px-3 pt-2 empty:hidden" : "contents"}>
            {state.recovery && !sending && (
               <RecoveryCard
                  recovery={state.recovery}
                  canRetry={failed.length > 0}
                  onRetry={() => void retry()}
                  onContinue={() => void continueWithSummary()}
               />
            )}
            {error && !(state.recovery && failed.length > 0) && (
               <div role="alert" className="mb-2 whitespace-pre-wrap text-xs text-destructive">
                  {error}
                  {speech.errorAction(error)}
               </div>
            )}
            {state.backgroundJobs.length > 0 && <BackgroundJobs jobs={state.backgroundJobs} />}
         </div>
         <div
            ref={boxRef}
            className={cn(
               "px-3 pb-2 pt-3 transition-colors",
               tray
                  ? cn(
                       "border-t",
                       speech.recording && "border-t-destructive/45",
                       dragging
                          ? "bg-accent/40"
                          : "bg-[color-mix(in_oklab,var(--foreground)_4%,var(--background))]",
                    )
                  : cn(
                       "rounded-2xl border bg-card dark:border-card",
                       elevated ? "shadow-overlay" : "shadow-sm",
                       dragging
                          ? "border-ring bg-accent/40 dark:border-ring"
                          : speech.recording
                            ? "border-destructive/45 dark:border-destructive/45"
                            : "focus-within:border-ring/50 dark:focus-within:border-border",
                    ),
            )}
            {...boxHandlers}
         >
            <input ref={fileInput} type="file" multiple hidden {...inputProps} />
            {context && <ContextChip context={context} />}
            {issueContext.length > 0 && (
               <IssueContextChip issues={issueContext} onRemove={() => setDropIssueContext(true)} />
            )}
            {attachments.length > 0 && (
               <AttachmentChips
                  items={attachments}
                  onRemove={(id) => setAttachments((cur) => cur.filter((a) => a.id !== id))}
               />
            )}
            {comments.length > 0 && (
               <CommentChips
                  className="pb-1.5"
                  comments={comments}
                  onRemove={(id) => {
                     if (!lineChips.some((c) => c.id === id)) return removeReviewComment(key, id);
                     api.deleteComment(id).catch((err) => setError(errText(err)));
                  }}
               />
            )}
            {/* While recording, the live text shows in the editor, where the text goes at the stop. */}
            <VoiceLiveContext value={speech.model}>
               <PromptEditor
                  ref={ref}
                  placeholder={
                     running
                        ? "Agent is working... (a message goes to it now)"
                        : sending && (state.restoring || state.process?.state === "starting")
                          ? "Agent is starting... (a message goes to it once ready)"
                          : threadId
                            ? "Ask in this side thread"
                            : "Message the Agent. Type / for commands."
                  }
                  commands={used}
                  menuOpen={count > 0}
                  onMenuKey={onMenuKey}
                  onUnchip={onUnchip}
                  onToken={onToken}
                  onIssueKeys={(keys) => {
                     setIssueKeys((cur) => (cur.join("\n") === keys.join("\n") ? cur : keys));
                     if (!keys.length) setDropIssueContext(false);
                  }}
                  onChange={(t, md) => {
                     onTextChange(t);
                     setText(t);
                     setLines(lineCount(md));
                     saveDraft(t);
                     speech.edited();
                  }}
                  onSubmit={send}
                  onOverflowChange={setOverflow}
               />
            </VoiceLiveContext>
            <div className="flex flex-wrap items-center gap-1 pt-1">
               <Tooltip content="Attach files or images">
                  <button
                     type="button"
                     className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground disabled:opacity-50"
                     aria-label="Attach files or images"
                     disabled={readOnly}
                     onClick={() => void attach().catch((err) => setError(errText(err)))}
                  >
                     <Paperclip className="size-4" />
                  </button>
               </Tooltip>
               {speech.mic}
               {/* While recording, its status in place of the pickers: no new line comes in. */}
               {speech.status ?? (
                  <>
                     {/* Side Threads follow Main's config except the mode, which they own: only the mode picker there. */}
                     <ConfigBar
                        compact={narrow}
                        modeOnly={!!threadId}
                        agentSwitch={agentSwitch}
                        side={menuSide}
                        options={state.configOptions}
                        onChange={(id, value) => {
                           setError(null);
                           if (onConfigChange) return onConfigChange(id, value);
                           api.setConfigOption(id, value, threadId).catch((err) =>
                              setError(errText(err)),
                           );
                        }}
                     />
                     <div className="flex-1" />
                  </>
               )}
               {overflow && (
                  <span className="text-xs tabular-nums text-muted-foreground">{lines} lines</span>
               )}
               {contextRing && pct != null && (
                  <ContextRing pct={pct} used={state.usage!.used} size={state.usage!.size} />
               )}
               <SendStopButton
                  running={running}
                  disabled={
                     (!text.trim() && comments.length === 0 && attachments.length === 0) ||
                     readOnly ||
                     speech.active
                  }
                  onSend={send}
                  onStop={stop}
               />
            </div>
         </div>
      </div>
   );
}
