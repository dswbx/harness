import type { VoiceClock, VoiceClockSample } from "@harness/api";
import { SAMPLE_RATE } from "./pcm";

// Maps `performance.now()` to audio time (ADR 0044). The audio clock can run behind wall time (a stall when
// a Bluetooth route switches), so a UI action's time goes through the latest `getOutputTimestamp()` reading,
// taken again with each chunk. Pure: no DOM.

/** One `AudioContext.getOutputTimestamp()` reading. */
export type OutputTs = { contextTime: number; performanceTime: number };
export type ClockMethod = "output-timestamp" | "perf-fallback";

export type ClockState = {
   sampleRate: number;
   /** Context frame of the first sample sent; null before the first chunk. */
   startFrame: number | null;
   /** `performance.now()` when capture started. */
   perfAtStart: number;
   /** The latest valid reading. */
   ts: OutputTs | null;
};

/** At most this many readings go into the Voice Bundle (10 a second: over 16 minutes). */
export const MAX_CLOCK_SAMPLES = 10_000;

/** A reading as the browser gives it: fields may be missing. */
export type RawTs = { contextTime?: number; performanceTime?: number };

/** A reading WebKit gives before the context runs is all zeros. */
export const isValidTs = (ts: RawTs | null | undefined): ts is OutputTs =>
   !!ts && (ts.performanceTime ?? 0) > 0 && (ts.contextTime ?? 0) > 0;

export const frameToMs = (frame: number, startFrame: number, sampleRate = SAMPLE_RATE) =>
   ((frame - startFrame) / sampleRate) * 1000;

/** Audio ms (since the first sample sent) at `perf` (`performance.now()`). */
export function perfToAudioMs(s: ClockState, perf: number): { tMs: number; method: ClockMethod } {
   if (s.startFrame !== null && isValidTs(s.ts)) {
      const ctxTime = s.ts.contextTime + (perf - s.ts.performanceTime) / 1000;
      return {
         tMs: frameToMs(ctxTime * s.sampleRate, s.startFrame, s.sampleRate),
         method: "output-timestamp",
      };
   }
   return { tMs: perf - s.perfAtStart, method: "perf-fallback" };
}

/** `performance.now()` at audio ms `tMs`: the inverse of `perfToAudioMs`. */
export function audioMsToPerf(s: ClockState, tMs: number): number {
   if (s.startFrame !== null && isValidTs(s.ts)) {
      const ctxTime = (s.startFrame + (tMs / 1000) * s.sampleRate) / s.sampleRate;
      return s.ts.performanceTime + (ctxTime - s.ts.contextTime) * 1000;
   }
   return s.perfAtStart + tMs;
}

/** The clock of one recording: its state and the readings kept for the Voice Bundle. */
export class VoiceClockRecorder {
   state: ClockState;
   private samples: VoiceClockSample[] = [];
   private usedTs = false;

   constructor(perfAtStart: number, sampleRate = SAMPLE_RATE) {
      this.state = { sampleRate, startFrame: null, perfAtStart, ts: null };
   }

   /** The frame of the first chunk: audio time 0. Only the first call counts. */
   setStart(frame: number) {
      if (this.state.startFrame === null) this.state.startFrame = frame;
   }

   /** Adds a reading; invalid ones and repeats are skipped. */
   add(ts: RawTs | null | undefined) {
      if (!isValidTs(ts)) return;
      const last = this.state.ts;
      this.state.ts = { contextTime: ts.contextTime, performanceTime: ts.performanceTime };
      if (last && last.contextTime === ts.contextTime) return;
      if (this.samples.length < MAX_CLOCK_SAMPLES)
         this.samples.push({ context_time: ts.contextTime, performance_time: ts.performanceTime });
   }

   /** Audio ms at `perf`. */
   audioMs(perf: number): number {
      const r = perfToAudioMs(this.state, perf);
      if (r.method === "output-timestamp") this.usedTs = true;
      return r.tMs;
   }

   /** What `VoiceStop` sends. */
   toVoiceClock(device?: string | null): VoiceClock {
      const s = this.state;
      return {
         method: isValidTs(s.ts) || this.usedTs ? "output-timestamp" : "perf-fallback",
         sample_rate: s.sampleRate,
         start_frame: s.startFrame,
         perf_at_start: s.perfAtStart,
         samples: this.samples,
         device: device || null,
      };
   }
}
