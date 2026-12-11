import type { SessionApi, VoiceSurface } from "@harness/api";
import { errText } from "@harness/api";
import { type RefObject, useEffect, useRef } from "react";
import { useVoiceAvailability } from "../voice/availability";
import { getVoiceChips, setVoiceChips, useVoiceChips, type VoiceChipItem } from "../voice/chips";
import { parseHoldKey, registerHoldTarget } from "../voice/holdKey";
import { MicButton } from "../voice/MicButton";
import { wordCount } from "../voice/model";
import { useVoice, type VoiceCapture } from "../voice/useVoice";
import { VoiceChips } from "../voice/VoiceChip";
import { VoiceLiveText } from "../voice/VoiceLiveText";
import type { PromptEditorHandle } from "./PromptEditor";

/** Voice input in a prompt box (ADR 0044). Only in an existing Session. */
export type PromptVoice = {
   surface: VoiceSurface;
   /** The window's main prompt box: it gets the hold key while no other box has focus. */
   main?: boolean;
   /** Opens the mic (tests); default the real one. */
   capture?: () => Promise<VoiceCapture>;
};

/**
 * The prompt box's voice parts: the mic, the live text while recording, and the chips of stopped
 * recordings (kept per composer `key`). On stop the text goes into the editor at the caret. Shown only while
 * voice input is ready (or downloading: a disabled mic).
 */
export function usePromptVoice({
   api,
   key,
   threadId,
   voice,
   editor,
   boxRef,
   readOnly,
   setError,
}: {
   api: SessionApi;
   key: string;
   /** The Thread spoken to; null: the Main Thread (also for a Thread not started yet). */
   threadId: string | null;
   voice: PromptVoice | undefined;
   editor: RefObject<PromptEditorHandle | null>;
   boxRef: RefObject<HTMLElement | null>;
   readOnly: boolean;
   setError: (e: string | null) => void;
}) {
   const avail = useVoiceAvailability();
   const state = avail?.state;
   const shown = !!voice && !readOnly && (state?.type === "Ready" || state?.type === "Downloading");
   const ready = shown && state?.type === "Ready";
   const chips = useVoiceChips(key);
   const v = useVoice({
      api,
      threadId,
      surface: voice?.surface ?? "chat",
      capture: voice?.capture,
      onDone: (r) => {
         if (!r.text) {
            setError("No speech was heard.");
            void api.voiceDiscard(r.recordingId).catch(() => {});
            return;
         }
         editor.current?.insertText(r.text);
         setVoiceChips(key, [
            ...getVoiceChips(key),
            {
               recordingId: r.recordingId,
               durationMs: r.durationMs,
               words: wordCount(r.text),
               actions: r.actions,
               timeline: r.timelineMd,
            },
         ]);
      },
   });
   const ctl = useRef(v);
   ctl.current = v;

   const { error, phase } = v.model;
   useEffect(() => {
      if (error) setError(error.message);
   }, [error, setError]);
   useEffect(() => {
      if (phase === "starting") setError(null);
   }, [phase, setError]);

   const holdKey = parseHoldKey(avail?.settings.hold_key);
   const holdRef = useRef(holdKey);
   holdRef.current = holdKey;
   const main = !!voice?.main;
   useEffect(() => {
      if (!ready) return;
      return registerHoldTarget({
         el: () => boxRef.current,
         main,
         key: () => holdRef.current,
         down: () => ctl.current.start(),
         up: () => ctl.current.stop(),
      });
   }, [ready, main, boxRef]);

   // Escape cancels a recording (before any menu or popover sees it).
   const active = v.active;
   useEffect(() => {
      if (!active) return;
      const onKey = (e: KeyboardEvent) => {
         if (e.key !== "Escape") return;
         e.preventDefault();
         e.stopPropagation();
         ctl.current.cancel();
      };
      window.addEventListener("keydown", onKey, true);
      return () => window.removeEventListener("keydown", onKey, true);
   }, [active]);

   const discard = (id: string) => {
      setVoiceChips(
         key,
         getVoiceChips(key).filter((c) => c.recordingId !== id),
      );
      api.voiceDiscard(id).catch((e) => setError(errText(e)));
   };

   return {
      mic:
         shown && state ? (
            <MicButton
               state={state}
               phase={phase}
               level={v.model.level}
               holdKey={holdKey}
               onClick={v.toggle}
            />
         ) : null,
      live: active ? <VoiceLiveText model={v.model} /> : null,
      chips:
         chips.length > 0 ? (
            <VoiceChips items={chips} sessionId={api.sessionId} onDiscard={discard} />
         ) : null,
      /** Recording, or about to: sending waits. */
      active,
      /** The chips a message takes with it: removed from the box. */
      take(): VoiceChipItem[] {
         const items = getVoiceChips(key);
         setVoiceChips(key, []);
         return items;
      },
      /** Puts chips back (a send failed, or "Edit" on a pending message). */
      restore(items: VoiceChipItem[] | undefined) {
         if (items?.length) setVoiceChips(key, [...items, ...getVoiceChips(key)]);
      },
   };
}

/** The recording ids of a message's voice chips. */
export const voiceIds = (items: VoiceChipItem[] | undefined) =>
   (items ?? []).map((c) => c.recordingId);
