import type { SessionApi, VoiceSurface } from "@harness/api";
import { errText, openExternalUrl } from "@harness/api";
import { Button } from "@harness/ui";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useVoiceAvailability } from "../voice/availability";
import { getVoiceChips, setVoiceChips, type VoiceChipItem } from "../voice/chips";
import { parseHoldKey, registerHoldTarget } from "../voice/holdKey";
import { MicButton } from "../voice/MicButton";
import { type VoiceResult, wordCount } from "../voice/model";
import { useVoice, type VoiceCapture } from "../voice/useVoice";
import { VoiceStatus } from "../voice/VoiceStatus";
import type { VoicePart } from "./editor/VoiceActionNode";
import type { PromptEditorHandle } from "./PromptEditor";

/** Voice input in a prompt box (ADR 0044). Only in an existing Session. */
export type PromptVoice = {
   surface: VoiceSurface;
   /** The window's main prompt box: it gets the hold key while no other box has focus. */
   main?: boolean;
   /** Opens the mic (tests); default the real one. */
   capture?: () => Promise<VoiceCapture>;
};

/** The error line when macOS blocks the mic; a button next to it opens `MIC_SETTINGS_URL`. */
const NO_MIC_ACCESS =
   "Harness has no mic access. Allow it in System Settings › Privacy & Security › Microphone.";
/**
 * The Microphone page of System Settings. The only non-web link the app may open: the opener scope in
 * `crates/harness-tauri/capabilities/default.json` allows exactly this one.
 */
export const MIC_SETTINGS_URL =
   "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone";
/** How long the footer says "Recording cancelled". */
const CANCELLED_MS = 2000;

/**
 * What a stopped recording puts in the editor: the lines of its timeline in order (words without
 * fillers, as the Agent gets them; each action as a chip). Without lines (an older core): its text.
 */
export function voiceParts(r: VoiceResult): VoicePart[] {
   if (r.items.length === 0) return [r.text];
   return r.items.map((i) =>
      i.kind === "action"
         ? {
              recordingId: r.recordingId,
              action: i.action ?? null,
              kind: i.action_kind ?? null,
              text: i.text,
           }
         : i.text,
   );
}

/**
 * The prompt box's voice parts (ADR 0044): the mic and the status in the footer while recording. While
 * recording the editor is read-only and shows the live text where the text will go (at the caret); on
 * stop the words and the action chips stay there. The stopped recordings wait here (per composer `key`)
 * until a message takes them; emptying the editor discards them. The mic shows while voice input is on in
 * Settings, disabled with the reason until it is ready.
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
   // Voice on in Settings: a mic, disabled with the reason until it is ready (starting, failed, not
   // supported). Voice off: no mic.
   const on =
      avail?.settings.enabled === true || state?.type === "Ready" || state?.type === "Downloading";
   const shown = !!voice && !readOnly && !!state && on;
   const ready = shown && state?.type === "Ready";
   const [cancelled, setCancelled] = useState(false);
   /** The editor shows a recording's live text. */
   const live = useRef(false);
   const endLive = (parts: VoicePart[] | null) => {
      if (!live.current) return;
      live.current = false;
      editor.current?.endVoice(parts);
   };
   const v = useVoice({
      api,
      threadId,
      surface: voice?.surface ?? "chat",
      capture: voice?.capture,
      onDone: (r) => {
         if (!r.text) {
            endLive(null);
            setError("No speech was heard.");
            void api.voiceDiscard(r.recordingId).catch(() => {});
            return;
         }
         endLive(voiceParts(r));
         setVoiceChips(key, [
            ...getVoiceChips(key),
            {
               recordingId: r.recordingId,
               durationMs: r.durationMs,
               words: wordCount(r.text),
               actions: r.actions,
               timeline: r.timelineMd,
               items: r.items,
            },
         ]);
      },
   });
   const ctl = useRef(v);
   ctl.current = v;

   const { error, phase } = v.model;
   const active = v.active;
   useEffect(() => {
      if (error) setError(error.kind === "permission" ? NO_MIC_ACCESS : error.message);
   }, [error, setError]);
   useEffect(() => {
      if (phase === "starting") setError(null);
   }, [phase, setError]);

   // The editor follows the recording: read-only with the live text while it runs; back as it was when it
   // was cancelled or failed (a stop with text ends it in `onDone`). Before paint: no frame with a caret.
   // biome-ignore lint/correctness/useExhaustiveDependencies: `endLive` reads refs only.
   useLayoutEffect(() => {
      if (active && !live.current) {
         live.current = true;
         setCancelled(false);
         editor.current?.startVoice();
      } else if (!active && live.current) {
         endLive(null);
         if (phase === "idle") setCancelled(true);
      }
   }, [active, phase, editor]);
   useEffect(() => {
      if (!cancelled) return;
      const t = setTimeout(() => setCancelled(false), CANCELLED_MS);
      return () => clearTimeout(t);
   }, [cancelled]);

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

   /** Whether the editor was empty at its last change, for this `key`. */
   const wasEmpty = useRef<{ key: string; empty: boolean } | null>(null);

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
      /** The running recording, for the live text in the editor (`VoiceLiveContext`). */
      model: active ? v.model : null,
      /** Recording (not starting or stopping): the box border turns red. */
      recording: phase === "recording",
      /** In place of the model and mode pickers while a recording runs, and shortly after a cancel. */
      status: active || cancelled ? <VoiceStatus model={v.model} cancelled={cancelled} /> : null,
      /** What goes next to the error line: "Open System Settings" when macOS blocks the mic. */
      errorAction: (error: string | null) =>
         error === NO_MIC_ACCESS ? (
            <Button
               variant="outline"
               size="sm"
               className="ml-2 h-6 px-2 text-xs"
               onClick={() => openExternalUrl(MIC_SETTINGS_URL, (e) => setError(errText(e)))}
            >
               Open System Settings
            </Button>
         ) : null,
      /** Recording, or about to: sending waits. */
      active,
      /**
       * The editor changed. When the user emptied it (no text, no action chip), the stopped recordings
       * waiting in the box are discarded: their words are gone. Only a change from not empty, within
       * one `key` and outside a recording (a draft loading after a switch is no such change).
       */
      edited() {
         const empty = editor.current?.isEmpty() ?? true;
         const prev = wasEmpty.current;
         wasEmpty.current = { key, empty };
         if (!empty || !prev || prev.key !== key || prev.empty || live.current) return;
         const items = getVoiceChips(key);
         if (items.length === 0) return;
         setVoiceChips(key, []);
         for (const c of items) api.voiceDiscard(c.recordingId).catch((e) => setError(errText(e)));
      },
      /** The recordings a message takes with it: removed from the box. */
      take(): VoiceChipItem[] {
         const items = getVoiceChips(key);
         setVoiceChips(key, []);
         return items;
      },
      /** Puts recordings back (a send failed, or "Edit" on a pending message). */
      restore(items: VoiceChipItem[] | undefined) {
         if (items?.length) setVoiceChips(key, [...items, ...getVoiceChips(key)]);
      },
   };
}

/** The recording ids of a message's voice recordings. */
export const voiceIds = (items: VoiceChipItem[] | undefined) =>
   (items ?? []).map((c) => c.recordingId);
