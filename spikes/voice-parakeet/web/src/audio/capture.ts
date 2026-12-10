import { type ClockMethod, type ClockState, perfToAudioMs, SAMPLE_RATE } from "./clock";
import workletUrl from "./worklet.ts?worker&url";

export type Source = { kind: "mic" } | { kind: "file"; name: string };

export type CaptureHandlers = {
  onChunk: (samples: Float32Array) => void;
  onLevel: (rms: number) => void;
  /** File source finished playing (before the +1 s tail). */
  onFileEnded: () => void;
};

/** One recording's audio graph. Create a new Capture per recording. */
export class Capture {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private tail: ReturnType<typeof setTimeout> | null = null;
  clock: ClockState = {
    sampleRate: SAMPLE_RATE,
    startFrame: null,
    exact: false,
    ts: null,
    perfAtStart: 0,
  };
  private firstChunkSeen = false;

  async start(source: Source, h: CaptureHandlers) {
    const ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
    this.ctx = ctx;
    await ctx.audioWorklet.addModule(workletUrl);
    const node = new AudioWorkletNode(ctx, "capture");
    this.node = node;
    // Keep the node pulled by the graph, but silent.
    const mute = ctx.createGain();
    mute.gain.value = 0;
    node.connect(mute).connect(ctx.destination);

    let fileBuf: AudioBuffer | null = null;
    if (source.kind === "file") {
      const res = await fetch(`/api/samples/${encodeURIComponent(source.name)}`);
      if (!res.ok) throw new Error(`sample fetch failed: ${res.status}`);
      fileBuf = await ctx.decodeAudioData(await res.arrayBuffer());
    } else {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false },
      });
    }
    if (ctx.state !== "running") await ctx.resume();

    // Approximate start frame until the first chunk arrives.
    this.clock.perfAtStart = performance.now();
    this.clock.startFrame = ctx.currentTime * ctx.sampleRate;
    this.clock.exact = false;
    this.refreshTs();

    node.port.onmessage = (e: MessageEvent<{ frame: number; samples: Float32Array }>) => {
      const { frame, samples } = e.data;
      if (!this.firstChunkSeen) {
        this.firstChunkSeen = true;
        this.clock.startFrame = frame;
        this.clock.exact = true;
      }
      this.refreshTs();
      let sum = 0;
      for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
      h.onLevel(Math.sqrt(sum / samples.length));
      h.onChunk(samples);
    };

    if (source.kind === "mic" && this.stream) {
      ctx.createMediaStreamSource(this.stream).connect(node);
    } else if (fileBuf) {
      const src = ctx.createBufferSource();
      src.buffer = fileBuf;
      src.connect(node);
      src.connect(ctx.destination);
      src.onended = () => h.onFileEnded();
      src.start();
    }
  }

  private refreshTs() {
    if (!this.ctx) return;
    const t = this.ctx.getOutputTimestamp?.();
    if (t && t.contextTime !== undefined && t.performanceTime !== undefined) {
      this.clock.ts = { contextTime: t.contextTime, performanceTime: t.performanceTime };
    }
  }

  /** Audio ms for "now". */
  now(): { tMs: number; method: ClockMethod } {
    this.refreshTs();
    return perfToAudioMs(this.clock, performance.now());
  }

  async stop() {
    if (this.tail) clearTimeout(this.tail);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.node?.port.close();
    this.node?.disconnect();
    if (this.ctx && this.ctx.state !== "closed") await this.ctx.close();
    this.ctx = null;
  }
}
