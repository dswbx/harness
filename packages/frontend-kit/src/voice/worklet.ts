// Runs in the AudioWorkletGlobalScope (ADR 0044): turns the mic's 128-frame blocks into 100 ms chunks of
// 16-bit samples and posts each with the frame of its first sample. A "flush" message posts what is left.
import { Chunker, type PcmChunk } from "./pcm";

declare class AudioWorkletProcessor {
   readonly port: MessagePort;
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;
declare const currentFrame: number;

class CaptureProcessor extends AudioWorkletProcessor {
   private chunker = new Chunker();

   constructor() {
      super();
      this.port.onmessage = (e: MessageEvent) => {
         if (e.data !== "flush") return;
         const c = this.chunker.flush();
         if (c) this.post(c);
         this.port.postMessage({ flushed: true });
      };
   }

   private post(c: PcmChunk) {
      this.port.postMessage({ frame: c.frame, samples: c.samples }, [
         c.samples.buffer as ArrayBuffer,
      ]);
   }

   process(inputs: Float32Array[][]): boolean {
      const ch = inputs[0]?.[0];
      if (ch) for (const c of this.chunker.push(currentFrame, ch)) this.post(c);
      return true;
   }
}

registerProcessor("harness-voice-capture", CaptureProcessor);
