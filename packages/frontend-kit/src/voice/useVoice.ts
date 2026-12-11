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

/** The note `ActionLog` adds when it dropped actions: no action itself. */
const DROPPED = "actions.dropped";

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
   samples: number;
   /** Stop as soon as it started (a hold key released early). */
   stopSoon: boolean;
   /** A stop is under way: a second one does nothing. */
   stopping: boolean;
   /** The mic and action sources are stopped. */
   ended: boolean;
   /** The user cancelled: no error, no result. */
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
 * Voice input of one prompt box (ADR 0044): starts the mic and a Voice Recording, sends the audio in order,
 * shows live text, and on stop calls `onDone` with the transcript. Cancels on unmount.
 */
export function useVoice({
   api,
   threadId,
   surface,
   onDone,
   capture = openCapture,
}: {
   api: Pick<SessionApi, "voiceStart" | "voiceAudio" | "voiceStop" | "voiceCancel">;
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

   const stopRun = useCallback(
      async (r: Run) => {
         const id = r.id;
         if (!id || !r.capture || r.ended || r.stopping) return;
         r.stopping = true;
         dispatch({ type: "stop" });
         const cap = r.capture;
         await cap.flush();
         const clock = cap.clock.toVoiceClock(cap.device);
         const actions = r.actions?.stop() ?? [];
         r.actions = null;
         dispatch({ type: "actions", actions });
         await end(r);
         await r.chain;
         try {
            const res = await props.current.api.voiceStop(id, actions, clock);
            const result: VoiceResult = {
               recordingId: res.recording_id,
               text: res.text.trim(),
               durationMs: Math.round((r.samples / SAMPLE_RATE) * 1000),
               actions: actions.filter((a) => a.kind !== DROPPED).length,
               timelineMd: res.timeline_md,
               items: res.items,
            };
            clear(r);
            dispatch({ type: "stopped", result });
            props.current.onDone(result);
         } catch (e) {
            clear(r);
            dispatch({ type: "fail", error: { kind: "failed", message: errText(e) } });
         }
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
         samples: 0,
         stopSoon: false,
         stopping: false,
         ended: false,
         cancelled: false,
      };
      run.current = r;
      windowRun = r;
      dispatch({ type: "start" });
      const { api, threadId, surface, capture } = props.current;
      const onChunk = (c: CaptureChunk) => {
         if (r.ended) return;
         r.samples = c.firstSample + c.samples;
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
         dispatch({ type: "started", recordingId: id });
         if (r.stopSoon) void stopRun(r);
      });
   }, [end, clear, send, stopRun]);

   const stop = useCallback(() => {
      const r = run.current;
      if (!r) return;
      if (!r.id) r.stopSoon = true;
      else void stopRun(r);
   }, [stopRun]);

   const cancel = useCallback(() => {
      const r = run.current;
      if (!r) return;
      r.cancelled = true;
      if (r.id) void props.current.api.voiceCancel(r.id).catch(() => {});
      void end(r);
      clear(r);
      dispatch({ type: "cancel" });
   }, [end, clear]);

   const toggle = useCallback(() => {
      if (run.current) stop();
      else start();
   }, [start, stop]);

   // A recording never outlives its prompt box.
   useEffect(
      () => () => {
         const r = run.current;
         if (!r) return;
         r.cancelled = true;
         if (r.id && !r.ended) void props.current.api.voiceCancel(r.id).catch(() => {});
         void end(r);
         if (windowRun === r) windowRun = null;
      },
      [end],
   );

   return { model, active: isActive(model.phase), start, stop, cancel, toggle };
}
