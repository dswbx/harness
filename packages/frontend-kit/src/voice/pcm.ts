// 16 kHz mono PCM for Voice Recordings (ADR 0044). Pure: the capture worklet imports it too, so no DOM here.

/** The rate the AudioContext runs at, and the core expects. */
export const SAMPLE_RATE = 16000;
/** One chunk sent to the core: 100 ms. */
export const CHUNK_SAMPLES = 1600;

/** Float samples (-1..1) to signed 16-bit. Values out of range are clamped. */
export function toS16(f: Float32Array): Int16Array {
   const out = new Int16Array(f.length);
   for (let i = 0; i < f.length; i++) {
      const v = Math.max(-1, Math.min(1, f[i] ?? 0));
      out[i] = v < 0 ? Math.round(v * 0x8000) : Math.round(v * 0x7fff);
   }
   return out;
}

/** The bytes of `s` in little-endian order (s16le), as the core takes them. */
export function s16leBytes(s: Int16Array): Uint8Array {
   const out = new Uint8Array(s.length * 2);
   const view = new DataView(out.buffer);
   for (let i = 0; i < s.length; i++) view.setInt16(i * 2, s[i] ?? 0, true);
   return out;
}

/** Root mean square of 16-bit samples, scaled to 0..1. */
export function rmsS16(s: Int16Array): number {
   if (s.length === 0) return 0;
   let sum = 0;
   for (let i = 0; i < s.length; i++) {
      const v = (s[i] ?? 0) / 0x8000;
      sum += v * v;
   }
   return Math.sqrt(sum / s.length);
}

/** A full chunk: 16-bit samples and the audio context frame of its first sample. */
export type PcmChunk = { frame: number; samples: Int16Array };

/**
 * Collects blocks of float samples (128 frames each in a worklet) into chunks of `size` samples.
 * `push` gets the frame of the block's first sample and returns the chunks it completed.
 */
export class Chunker {
   private buf: Float32Array;
   private n = 0;
   private start = 0;

   constructor(readonly size = CHUNK_SAMPLES) {
      this.buf = new Float32Array(size);
   }

   push(frame: number, block: Float32Array): PcmChunk[] {
      const out: PcmChunk[] = [];
      let i = 0;
      while (i < block.length) {
         if (this.n === 0) this.start = frame + i;
         const take = Math.min(this.size - this.n, block.length - i);
         this.buf.set(block.subarray(i, i + take), this.n);
         this.n += take;
         i += take;
         if (this.n === this.size) {
            out.push({ frame: this.start, samples: toS16(this.buf) });
            this.n = 0;
         }
      }
      return out;
   }

   /** What is left (less than a chunk), or null. Empties it. */
   flush(): PcmChunk | null {
      if (this.n === 0) return null;
      const c = { frame: this.start, samples: toS16(this.buf.subarray(0, this.n)) };
      this.n = 0;
      return c;
   }
}
