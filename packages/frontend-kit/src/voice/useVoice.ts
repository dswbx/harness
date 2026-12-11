import type { SessionApi, VoiceSurface } from "@harness/api";
import { errText } from "@harness/api";
import { useCallback, useEffect, useReducer, useRef } from "react";
import { collectHotwords, currentContext, recordActions } from "./actions";
import type { Capture, CaptureChunk } from "./capture";
import {
   initialVoice,
   isActive,
   type VoiceError,
   type VoiceModel,
   type VoiceResult,
   voiceReducer,
} from "./model";
import { SAMPLE_RATE } from "./pcm";

/** The mic of one recording, as `useVoice` drives it (a fake in tests). */
export type VoiceCapture = Pick<Capture, "start" | "audioMs" | "flush" | "stop"> & {
   clock: Pick<Capture["clock"], "toVoiceClock">;
   device: string | null;
};

/** Opens the real mic: loaded on first use, so the worklet stays out of tests and the first bundle. */
const openCapture = async (): Promise<VoiceCapture> => new (await import("./capture")).Capture();

/** Maps a failed start to what the prompt box says. */
export function voiceError(e: unknown): VoiceError {
   if (e && typeof e === "object" && "kind" in e && typeof e.kind === "string" && "message" in e)
      return { kind: e.kind as VoiceError["kind"], message: String(e.message) };
   if ((e as { code?: unknown } | null)?.code === "unavailable")
      return {
         kind: "off",
         message: "Voice input is off or not ready. Turn it on in Settings > Voice.",
      };
   return { kind: "failed", message: errText(e) };
}

/** New actions reach the live text at most this often (a drag reports many). */
export const ACTIONS_UI_MS = 100;

/** The window's one running recording (any prompt box): a second start waits for it to end. */
let windowRun: object | null = null;

type Run = {
   id: string | null;
   capture: VoiceCapture | null;
   /** Chunks before the recording id is known. */
   queue: CaptureChunk[];
   /** `voiceAudio` calls in order. */
   chain: Promise<void>;
   actions: ReturnType<typeof recordActions> | null;
   /** A live-text update of the actions is due. */
   actionsDue: ReturnType<typeof setTimeout> | undefined;
   /** Stop as soon as it started (a hold key released early). */
   stopSoon: boolean;
   /** A stop is under way: a second one does nothing. */
   stopping: boolean;
   /** `voiceStop` was sent: a cancel after it discards the result instead. */
   stopSent: boolean;
   /** The mic and action sources are stopped. */
   ended: boolean;
   /** Cancelled (by the user, or the prompt box went away): no error, no result, no more dispatches. */
   cancelled: boolean;
};

export type VoiceController = {
   model: VoiceModel;
   /** Starting, recording or stopping. */
   active: boolean;
   start(): void;
   stop(): void;
   cancel(): void;
   /** Click on the mic: start, or stop when recording. */
   toggle(): void;
};

/**
 * Voice input of one prompt box (ADR 0047): starts the mic and a Voice Recording, sends the audio in order,
 * shows live text, and on stop calls `onDone` with the transcript. Cancels on unmount.
 */
export function useVoice({
   api,
   threadId,
   surface,
   onDone,
   capture = openCapture,
}: {
   api: Pick<
      SessionApi,
      "voiceStart" | "voiceAudio" | "voiceStop" | "voiceCancel" | "voiceDiscard"
   >;
   threadId: string | null;
   surface: VoiceSurface;
   onDone: (r: VoiceResult) => void;
   /** Opens the mic; default the real one. */
   capture?: () => Promise<VoiceCapture>;
}): VoiceController {
   const [model, dispatch] = useReducer(voiceReducer, initialVoice);
   const run = useRef<Run | null>(null);
   const props = useRef({ api, threadId, surface, onDone, capture });
   props.current = { api, threadId, surface, onDone, capture };

   const send = useCallback((r: Run, c: CaptureChunk) => {
      const id = r.id;
      if (!id) return;
      r.chain = r.chain.then(() =>
         props.current.api.voiceAudio(id, c.firstSample, c.pcm).catch((e) => {
            if (!r.ended) dispatch({ type: "warn", message: `Audio was lost: ${errText(e)}` });
         }),
      );
   }, []);

   /** Stops the mic and the action sources. `run` stays set until the caller is done. */
   const end = useCallback(async (r: Run) => {
      r.ended = true;
      clearTimeout(r.actionsDue);
      r.actions?.stop();
      r.actions = null;
      await r.capture?.stop();
   }, []);
   const clear = useCallback((r: Run) => {
      if (run.current === r) run.current = null;
      if (windowRun === r) windowRun = null;
   }, []);

   // After each await it checks `r.cancelled`: a cancel (Escape, unmount) while it stops ends it, and
   // nothing of this run reaches the model or `onDone` (a newer run may own them by then).
   const stopRun = useCallback(
      async (r: Run) => {
         const id = r.id;
         if (!id || !r.capture || r.ended || r.stopping) return;
         r.stopping = true;
         dispatch({ type: "stop" });
         const cap = r.capture;
         await cap.flush();
         if (r.cancelled) return;
         const clock = cap.clock.toVoiceClock(cap.device);
         const actions = r.actions?.stop() ?? [];
         r.actions = null;
         dispatch({ type: "actions", actions });
         await end(r);
         await r.chain;
         if (r.cancelled) return;
         r.stopSent = true;
         const { api } = props.current;
         let result: VoiceResult;
         try {
            const res = await api.voiceStop(id, actions, clock);
            result = { recordingId: res.recording_id, text: res.text.trim(), items: res.items };
         } catch (e) {
            if (r.cancelled) return;
            clear(r);
            dispatch({ type: "fail", error: { kind: "failed", message: errText(e) } });
            return;
         }
         if (r.cancelled) {
            void api.voiceDiscard(id).catch(() => {});
            return;
         }
         clear(r);
         dispatch({ type: "stopped" });
         props.current.onDone(result);
      },
      [end, clear],
   );

   const start = useCallback(() => {
      if (run.current || windowRun) return;
      const r: Run = {
         id: null,
         capture: null,
         queue: [],
         chain: Promise.resolve(),
         actions: null,
         actionsDue: undefined,
         stopSoon: false,
         stopping: false,
         stopSent: false,
         ended: false,
         cancelled: false,
      };
      run.current = r;
      windowRun = r;
      dispatch({ type: "start" });
      const { api, threadId, surface, capture } = props.current;
      const onChunk = (c: CaptureChunk) => {
         if (r.ended) return;
         dispatch({
            type: "chunk",
            rms: c.rms,
            ms: (c.samples / SAMPLE_RATE) * 1000,
            context: currentContext(surface),
         });
         if (r.id) send(r, c);
         else r.queue.push(c);
      };
      const words = collectHotwords(surface);
      const mic = capture().then(async (cap) => {
         r.capture = cap;
         await cap.start(onChunk);
         return cap;
      });
      const rec = api.voiceStart(
         { threadId, surface, hotwords: words.hotwords, labels: words.labels },
         (live) => {
            if (!r.ended) dispatch({ type: "live", live });
         },
      );
      void Promise.allSettled([mic, rec]).then(async ([m, s]) => {
         const id = s.status === "fulfilled" ? s.value : null;
         if (r.ended || m.status === "rejected" || !id) {
            if (id) void api.voiceCancel(id).catch(() => {});
            await end(r);
            if (r.cancelled) return;
            clear(r);
            if (m.status === "rejected") dispatch({ type: "fail", error: voiceError(m.reason) });
            else if (s.status === "rejected")
               dispatch({ type: "fail", error: voiceError(s.reason) });
            return;
         }
         r.id = id;
         const cap = m.value;
         const showActions = () => {
            r.actionsDue = undefined;
            if (r.actions && !r.ended) dispatch({ type: "actions", actions: r.actions.list() });
         };
         r.actions = recordActions(
            surface,
            (perf) => cap.audioMs(perf),
            () => {
               r.actionsDue ??= setTimeout(showActions, ACTIONS_UI_MS);
            },
         );
         for (const c of r.queue.splice(0)) send(r, c);
         dispatch({ type: "started" });
         if (r.stopSoon) void stopRun(r);
      });
   }, [end, clear, send, stopRun]);

   const stop = useCallback(() => {
      const r = run.current;
      if (!r) return;
      if (!r.id) r.stopSoon = true;
      else void stopRun(r);
   }, [stopRun]);

   /** Ends `r` without a result. Once `voiceStop` was sent, `stopRun` discards what it returns. */
   const drop = useCallback(
      (r: Run) => {
         r.cancelled = true;
         if (r.id && !r.stopSent) void props.current.api.voiceCancel(r.id).catch(() => {});
         void end(r);
         clear(r);
      },
      [end, clear],
   );

   const cancel = useCallback(() => {
      const r = run.current;
      if (!r) return;
      drop(r);
      dispatch({ type: "cancel" });
   }, [drop]);

   const toggle = useCallback(() => {
      if (run.current) stop();
      else start();
   }, [start, stop]);

   // A recording never outlives its prompt box.
   useEffect(
      () => () => {
         if (run.current) drop(run.current);
      },
      [drop],
   );

   return { model, active: isActive(model.phase), start, stop, cancel, toggle };
}
