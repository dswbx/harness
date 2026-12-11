// Runs in the AudioWorkletGlobalScope. Batches 128-frame blocks into ~40 ms chunks.
export {};

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;
declare const currentFrame: number;

const CHUNK = 640; // 40 ms at 16 kHz

class CaptureProcessor extends AudioWorkletProcessor {
  private buf = new Float32Array(CHUNK);
  private n = 0;
  private startFrame = 0;

  process(inputs: Float32Array[][]): boolean {
    const ch = inputs[0]?.[0];
    if (!ch) return true;
    let i = 0;
    while (i < ch.length) {
      if (this.n === 0) this.startFrame = currentFrame + i;
      const take = Math.min(CHUNK - this.n, ch.length - i);
      this.buf.set(ch.subarray(i, i + take), this.n);
      this.n += take;
      i += take;
      if (this.n === CHUNK) {
        const out = this.buf;
        this.port.postMessage({ frame: this.startFrame, samples: out }, [out.buffer]);
        this.buf = new Float32Array(CHUNK);
        this.n = 0;
      }
    }
    return true;
  }
}

registerProcessor("capture", CaptureProcessor);
