import { describe, expect, it } from "vitest";
import {
   audioMsToPerf,
   type ClockState,
   MAX_CLOCK_SAMPLES,
   perfToAudioMs,
   VoiceClockRecorder,
} from "./clock";

const state = (over: Partial<ClockState> = {}): ClockState => ({
   sampleRate: 16000,
   startFrame: 16000,
   perfAtStart: 1000,
   ts: { contextTime: 2, performanceTime: 5000 },
   ...over,
});

describe("perfToAudioMs", () => {
   it("maps through the latest output timestamp", () => {
      // Context time 2 s at perf 5000; the first sample was frame 16000 (1 s). Perf 5500 → 2.5 s → 1500 ms.
      expect(perfToAudioMs(state(), 5500)).toEqual({ tMs: 1500, method: "output-timestamp" });
   });

   it("falls back to performance.now() without a valid timestamp or a start frame", () => {
      expect(perfToAudioMs(state({ ts: { contextTime: 0, performanceTime: 0 } }), 1300)).toEqual({
         tMs: 300,
         method: "perf-fallback",
      });
      expect(perfToAudioMs(state({ startFrame: null }), 1300).method).toBe("perf-fallback");
   });

   it("a clock that runs behind wall time gives the audio time, not the wall time", () => {
      // 3.6 s of audio in 4 s of wall time: the reading at the end says where the audio is.
      const s = state({
         startFrame: 0,
         perfAtStart: 0,
         ts: { contextTime: 3.6, performanceTime: 4000 },
      });
      expect(perfToAudioMs(s, 4000).tMs).toBeCloseTo(3600);
   });

   it("audioMsToPerf is its inverse", () => {
      for (const perf of [1000, 5000, 7321.5]) {
         const { tMs } = perfToAudioMs(state(), perf);
         expect(audioMsToPerf(state(), tMs)).toBeCloseTo(perf);
      }
      expect(audioMsToPerf(state({ ts: null }), 250)).toBe(1250);
   });
});

describe("VoiceClockRecorder", () => {
   it("keeps valid readings once, the first start frame, and reports them for VoiceStop", () => {
      const r = new VoiceClockRecorder(100);
      r.add({ contextTime: 0, performanceTime: 0 });
      r.add(undefined);
      r.setStart(320);
      r.setStart(9999);
      r.add({ contextTime: 1, performanceTime: 200 });
      r.add({ contextTime: 1, performanceTime: 210 });
      r.add({ contextTime: 1.1, performanceTime: 300 });
      expect(r.audioMs(300)).toBeCloseTo(1080);
      expect(r.toVoiceClock("Built-in Mic")).toEqual({
         method: "output-timestamp",
         sample_rate: 16000,
         start_frame: 320,
         perf_at_start: 100,
         samples: [
            { context_time: 1, performance_time: 200 },
            { context_time: 1.1, performance_time: 300 },
         ],
         device: "Built-in Mic",
      });
   });

   it("says perf-fallback without readings, and caps the readings it keeps", () => {
      const r = new VoiceClockRecorder(0);
      expect(r.toVoiceClock().method).toBe("perf-fallback");
      for (let i = 1; i <= MAX_CLOCK_SAMPLES + 5; i++)
         r.add({ contextTime: i, performanceTime: i });
      expect(r.toVoiceClock().samples).toHaveLength(MAX_CLOCK_SAMPLES);
   });
});
