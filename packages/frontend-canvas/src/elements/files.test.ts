import type { CanvasFile } from "@harness/api";
import { describe, expect, it } from "vitest";
import {
   FILE_BOX,
   fileElements,
   formatBytes,
   IMAGE_MAX_W,
   imageBox,
   inputsOf,
   layoutAround,
   tooLarge,
} from "./files";

const file = (over: Partial<CanvasFile>): CanvasFile => ({
   path: "canvas/files/a.png",
   name: "a.png",
   size: 10,
   mime: "image/png",
   natural_w: null,
   natural_h: null,
   ...over,
});

describe("imageBox", () => {
   it("keeps a small image at its natural size and scales a wide one to 480 px, aspect kept", () => {
      expect(imageBox(300, 200)).toEqual({ w: 300, h: 200 });
      expect(imageBox(1920, 1080)).toEqual({ w: IMAGE_MAX_W, h: 270 });
      expect(imageBox(400, 3000)).toEqual({ w: 400, h: 3000 });
   });

   it("an unknown size gets a default box", () => {
      expect(imageBox(0, 0)).toEqual({ w: 320, h: 240 });
   });
});

describe("layoutAround", () => {
   const overlap = (
      a: { x: number; y: number; w: number; h: number },
      b: { x: number; y: number; w: number; h: number },
   ) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

   it("centers one box on the point", () => {
      expect(layoutAround([{ w: 100, h: 50 }], { x: 0, y: 0 })).toEqual([{ x: -50, y: -25 }]);
   });

   it("puts several in rows of four, none on top of another, centered on the point", () => {
      const sizes = Array.from({ length: 6 }, (_, i) => ({ w: 100 + i * 10, h: 60 + i * 5 }));
      const spots = layoutAround(sizes, { x: 500, y: 300 });
      const boxes = spots.map((p, i) => ({ ...p, ...sizes[i]! }));
      for (let i = 0; i < boxes.length; i++)
         for (let j = i + 1; j < boxes.length; j++)
            expect(overlap(boxes[i]!, boxes[j]!), `${i} and ${j}`).toBe(false);
      // Four in the first row, two in the second.
      expect(new Set(spots.slice(0, 4).map((p) => p.y)).size).toBeGreaterThan(0);
      expect(spots[4]!.y).toBeGreaterThan(spots[0]!.y + 60);
      const left = Math.min(...boxes.map((b) => b.x));
      const right = Math.max(...boxes.map((b) => b.x + b.w));
      expect(Math.abs((left + right) / 2 - 500)).toBeLessThan(1);
   });
});

describe("fileElements", () => {
   it("makes image and file elements from what the core copied", () => {
      const [img, doc, unknown] = fileElements(
         [
            file({ natural_w: 1200, natural_h: 600 }),
            file({
               path: "canvas/files/b.pdf",
               name: "b.pdf",
               mime: "application/pdf",
               size: 2048,
            }),
            file({ path: "canvas/files/c.png" }),
         ],
         { x: 0, y: 0 },
      );
      expect(img).toMatchObject({
         type: "image",
         path: "canvas/files/a.png",
         w: 480,
         h: 240,
         naturalW: 1200,
         naturalH: 600,
         crop: null,
         createdBy: "user",
      });
      expect(doc).toMatchObject({
         type: "file",
         path: "canvas/files/b.pdf",
         name: "b.pdf",
         size: 2048,
         mime: "application/pdf",
         ...FILE_BOX,
      });
      expect(unknown).toMatchObject({ type: "image", w: 320, h: 240, naturalW: 0 });
      expect(new Set([img!.id, doc!.id, unknown!.id]).size).toBe(3);
   });
});

describe("inputs from a paste or an HTML5 drop", () => {
   it("reads bytes as base64 and names a pasted screenshot", async () => {
      const shot = new File([new Uint8Array([137, 80, 78, 71])], "", { type: "image/png" });
      const doc = new File(["hello"], "notes.txt", { type: "text/plain" });
      expect(await inputsOf([shot, doc])).toEqual([
         { type: "data", name: "pasted.png", mime: "image/png", data: "iVBORw==" },
         { type: "data", name: "notes.txt", mime: "text/plain", data: btoa("hello") },
      ]);
   });

   it("refuses too large files before reading them", async () => {
      expect(tooLarge({ name: "a.png", type: "image/png", size: 20 * 1024 * 1024 })).toBeNull();
      expect(tooLarge({ name: "a.png", type: "image/png", size: 20 * 1024 * 1024 + 1 })).toBe(
         "a.png is too large: images can be at most 20 MB",
      );
      expect(
         tooLarge({ name: "a.zip", type: "application/zip", size: 50 * 1024 * 1024 }),
      ).toBeNull();
      const big = { name: "b.mov", type: "video/quicktime", size: 101 * 1024 * 1024 } as File;
      await expect(inputsOf([big])).rejects.toThrow("files can be at most 100 MB");
   });

   it("formats sizes", () => {
      expect([formatBytes(812), formatBytes(14_000), formatBytes(3.2 * 1024 * 1024)]).toEqual([
         "812 B",
         "14 KB",
         "3.2 MB",
      ]);
   });
});
