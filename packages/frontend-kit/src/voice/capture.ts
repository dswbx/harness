import { errText } from "@harness/api";
import { VoiceClockRecorder } from "./clock";
import { rmsS16, SAMPLE_RATE, s16leBytes } from "./pcm";
// Its own file in the build (a same-origin script, allowed by the CSP `script-src 'self'`), never a blob.
import workletUrl from "./worklet.ts?worker&url";

/** A chunk ready for `SessionApi.voiceAudio`: s16le bytes, the index of its first sample, its RMS. */
export type CaptureChunk = { firstSample: number; pcm: Uint8Array; rms: number; samples: number };

/** Why the mic could not start. */
export type CaptureErrorKind = "permission" | "unsupported" | "failed";

export class CaptureError extends Error {
   constructor(
      readonly kind: CaptureErrorKind,
      message: string,
   ) {
      super(message);
   }
}

/** Maps a `getUserMedia` or `AudioContext` failure to what the user can do about it. */
export function captureError(e: unknown): CaptureError {
   if (e instanceof CaptureError) return e;
   const name = e instanceof DOMException || e instanceof Error ? e.name : "";
   if (name === "NotAllowedError" || name === "SecurityError")
      return new CaptureError(
         "permission",
         "Harness may not use the microphone. Allow it in System Settings > Privacy & Security > Microphone.",
      );
   if (name === "NotFoundError" || name === "OverconstrainedError")
      return new CaptureError("failed", "No microphone found.");
   return new CaptureError("failed", `The microphone did not start: ${errText(e)}`);
}

/**
 * The mic of one Voice Recording (ADR 0047): a 16 kHz AudioContext and a worklet that posts 100 ms chunks
 * of 16-bit samples. Create one per recording.
 */
export class Capture {
   private ctx: AudioContext | null = null;
   private stream: MediaStream | null = null;
   private node: AudioWorkletNode | null = null;
   private flushed: (() => void) | null = null;
   clock = new VoiceClockRecorder(0);
   device: string | null = null;

   /** Asks for the mic and starts. `onChunk` gets each chunk in order. Throws a `CaptureError`. */
   async start(onChunk: (c: CaptureChunk) => void): Promise<void> {
      if (
         typeof AudioContext === "undefined" ||
         typeof AudioWorkletNode === "undefined" ||
         !navigator.mediaDevices?.getUserMedia
      )
         throw new CaptureError("unsupported", "This window cannot record audio.");
      try {
         const ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
         this.ctx = ctx;
         await ctx.audioWorklet.addModule(workletUrl);
         // Echo cancellation and noise suppression change the samples the model hears: off.
         this.stream = await navigator.mediaDevices.getUserMedia({
            audio: {
               channelCount: 1,
               echoCancellation: false,
               noiseSuppression: false,
               autoGainControl: false,
            },
         });
         if (!this.ctx) throw new CaptureError("failed", "Stopped.");
         this.device = this.stream.getAudioTracks()[0]?.label || null;
         const node = new AudioWorkletNode(ctx, "harness-voice-capture");
         this.node = node;
         // Pulled by the graph, but silent.
         const mute = ctx.createGain();
         mute.gain.value = 0;
         node.connect(mute).connect(ctx.destination);
         if (ctx.state !== "running") await ctx.resume();
         this.clock = new VoiceClockRecorder(performance.now(), ctx.sampleRate);
         this.readClock();
         let start: number | null = null;
         node.port.onmessage = (
            e: MessageEvent<{ frame: number; samples: Int16Array } | { flushed: true }>,
         ) => {
            if ("flushed" in e.data) {
               this.flushed?.();
               return;
            }
            const { frame, samples } = e.data;
            if (start === null) {
               start = frame;
               this.clock.setStart(frame);
            }
            this.readClock();
            onChunk({
               firstSample: frame - start,
               pcm: s16leBytes(samples),
               rms: rmsS16(samples),
               samples: samples.length,
            });
         };
         ctx.createMediaStreamSource(this.stream).connect(node);
      } catch (e) {
         await this.stop();
         throw captureError(e);
      }
   }

   private readClock() {
      this.clock.add(this.ctx?.getOutputTimestamp?.());
   }

   /** Audio ms at `perf` (`performance.now()`), for UI actions. */
   audioMs(perf = performance.now()): number {
      this.readClock();
      return this.clock.audioMs(perf);
   }

   /** Posts the samples the worklet still holds (less than a chunk), then resolves. */
   flush(): Promise<void> {
      const node = this.node;
      if (!node) return Promise.resolve();
      return new Promise<void>((resolve) => {
         const t = setTimeout(resolve, 300);
         this.flushed = () => {
            clearTimeout(t);
            resolve();
         };
         node.port.postMessage("flush");
      });
   }

   async stop(): Promise<void> {
      for (const t of this.stream?.getTracks() ?? []) t.stop();
      this.stream = null;
      if (this.node) {
         this.node.port.onmessage = null;
         this.node.disconnect();
         this.node = null;
      }
      const ctx = this.ctx;
      this.ctx = null;
      if (ctx && ctx.state !== "closed") await ctx.close().catch(() => {});
   }
}
