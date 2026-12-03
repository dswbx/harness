import { describe, expect, it } from "vitest";
import { BRACE_DEPTH, braceDepth, bracePath, facingOfBox, facingOfDrag, labelAtOf } from "./brace";
import type { CanvasElement } from "./schema";

const nums = (d: string) => d.match(/-?\d+(\.\d+)?/g)!.map(Number);

describe("brace", () => {
   it("is as deep as the short side, at most 24 px", () => {
      expect(braceDepth("right", 10, 300)).toBe(10);
      expect(braceDepth("right", 100, 300)).toBe(BRACE_DEPTH);
      expect(braceDepth("down", 300, 16)).toBe(16);
      expect(braceDepth("up", 300, 100)).toBe(BRACE_DEPTH);
   });

   it("faces right when taller than wide, else down", () => {
      expect(facingOfBox(20, 100)).toBe("right");
      expect(facingOfBox(100, 20)).toBe("down");
      expect(facingOfBox(50, 50)).toBe("down");
   });

   it("puts the tip in the middle of the facing side, inside the box", () => {
      for (const [facing, w, h] of [
         ["right", 24, 100],
         ["left", 24, 100],
         ["down", 100, 24],
         ["up", 100, 24],
      ] as const) {
         const d = bracePath(facing, w, h, 2);
         const pts = nums(d);
         // Every coordinate is inside the box.
         for (let i = 0; i < pts.length; i += 2) {
            expect(pts[i]!).toBeGreaterThanOrEqual(0);
            expect(pts[i]!).toBeLessThanOrEqual(w);
            expect(pts[i + 1]!).toBeGreaterThanOrEqual(0);
            expect(pts[i + 1]!).toBeLessThanOrEqual(h);
         }
         // The tip is the point at the facing side (inset by half the stroke), midway along the span.
         const tip = {
            right: [w - 1, h / 2],
            left: [1, h / 2],
            down: [w / 2, h - 1],
            up: [w / 2, 1],
         }[facing]!;
         const xy = pts.reduce<[number, number][]>((a, v, i) => {
            if (i % 2 === 0) a.push([v, pts[i + 1]!]);
            return a;
         }, []);
         expect(xy).toContainEqual(tip);
      }
   });

   it("stays in a strip of its depth: a long brace in a wide box is flush with the facing side", () => {
      const pts = nums(bracePath("right", 200, 300, 2));
      const xs = pts.filter((_, i) => i % 2 === 0);
      expect(Math.min(...xs)).toBeCloseTo(200 - BRACE_DEPTH + 1);
      expect(Math.max(...xs)).toBeCloseTo(199);
   });

   it("labels at the tip's side by default, below for icons", () => {
      const b = { type: "brace", facing: "up" } as CanvasElement;
      const i = { type: "icon" } as CanvasElement;
      expect(labelAtOf(b as never)).toBe("top");
      expect(labelAtOf({ ...b, labelAt: "center" } as never)).toBe("center");
      expect(labelAtOf(i as never)).toBe("bottom");
   });
});

describe("facingOfDrag", () => {
   it("points a tall brace the way the drag went across, a wide one the way it went up or down", () => {
      const o = { x: 100, y: 100 };
      expect(facingOfDrag(o, { x: 120, y: 300 })).toBe("right");
      expect(facingOfDrag(o, { x: 80, y: 300 })).toBe("left");
      expect(facingOfDrag(o, { x: 80, y: -100 })).toBe("left");
      expect(facingOfDrag(o, { x: 300, y: 120 })).toBe("down");
      expect(facingOfDrag(o, { x: 300, y: 80 })).toBe("up");
   });
});
