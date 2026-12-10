// Pure clock math. No DOM. All results are ms of audio time since startFrame.

export const SAMPLE_RATE = 16000;

export type OutputTs = { contextTime: number; performanceTime: number };
export type ClockMethod = "output-timestamp" | "perf-fallback";

export type ClockState = {
  sampleRate: number;
  /** Frame of the first sample sent. Approximate until `exact` is true. */
  startFrame: number | null;
  exact: boolean;
  ts: OutputTs | null;
  perfAtStart: number;
};

export function frameToMs(frame: number, startFrame: number, sampleRate = SAMPLE_RATE): number {
  return ((frame - startFrame) / sampleRate) * 1000;
}

export function msToFrames(ms: number, sampleRate = SAMPLE_RATE): number {
  return Math.round((ms / 1000) * sampleRate);
}

export function isValidTs(ts: OutputTs | null): ts is OutputTs {
  return !!ts && ts.performanceTime > 0 && ts.contextTime > 0;
}

/** Map a performance.now() value to audio ms. */
export function perfToAudioMs(
  state: ClockState,
  nowPerf: number,
): { tMs: number; method: ClockMethod } {
  if (state.startFrame !== null && isValidTs(state.ts)) {
    const ctxTime = state.ts.contextTime + (nowPerf - state.ts.performanceTime) / 1000;
    return {
      tMs: frameToMs(ctxTime * state.sampleRate, state.startFrame, state.sampleRate),
      method: "output-timestamp",
    };
  }
  return { tMs: nowPerf - state.perfAtStart, method: "perf-fallback" };
}
