import { describe, expect, it } from "vitest";
import { CHUNK_SAMPLES, Chunker, rmsS16, s16leBytes, toS16 } from "./pcm";

describe("toS16", () => {
   it("scales -1..1 to 16-bit and clamps out of range", () => {
      expect([...toS16(new Float32Array([0, 1, -1, 0.5, 2, -3]))]).toEqual([
         0, 32767, -32768, 16384, 32767, -32768,
      ]);
   });
});

describe("s16leBytes", () => {
   it("writes little-endian bytes", () => {
      expect([...s16leBytes(new Int16Array([1, -2, 0x1234]))]).toEqual([
         0x01, 0x00, 0xfe, 0xff, 0x34, 0x12,
      ]);
   });
});

describe("rmsS16", () => {
   it("is 0 for silence and an empty chunk, about 0.5 for a half-scale square", () => {
      expect(rmsS16(new Int16Array(10))).toBe(0);
      expect(rmsS16(new Int16Array(0))).toBe(0);
      expect(rmsS16(new Int16Array([16384, -16384]))).toBeCloseTo(0.5, 3);
   });
});

describe("Chunker", () => {
   it("collects 128-frame blocks into 100 ms chunks with the frame of their first sample", () => {
      const c = new Chunker();
      const out = [];
      // 13 blocks of 128 = 1664 frames from frame 5000: one full chunk, 64 left.
      for (let b = 0; b < 13; b++)
         out.push(...c.push(5000 + b * 128, new Float32Array(128).fill(0.5)));
      expect(out).toHaveLength(1);
      expect(out[0]?.frame).toBe(5000);
      expect(out[0]?.samples).toHaveLength(CHUNK_SAMPLES);
      expect(out[0]?.samples[0]).toBe(16384);
      const rest = c.flush();
      expect(rest?.frame).toBe(5000 + CHUNK_SAMPLES);
      expect(rest?.samples).toHaveLength(64);
      expect(c.flush()).toBeNull();
   });

   it("splits a block across two chunks", () => {
      const c = new Chunker(4);
      const out = c.push(10, new Float32Array([0, 0, 0, 0, 0, 0, 1, 1, 1, 1]));
      expect(out.map((x) => x.frame)).toEqual([10, 14]);
      expect(c.flush()?.frame).toBe(18);
   });
});
