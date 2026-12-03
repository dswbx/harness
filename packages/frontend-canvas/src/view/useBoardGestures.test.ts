import { describe, expect, it } from "vitest";
import { constrainGesture } from "./useBoardGestures";

const g = (tool: "brace" | "rect", cx: number, cy: number) => ({
   tool,
   sx: 100,
   sy: 100,
   cx,
   cy,
});

describe("constrainGesture for a brace", () => {
   it("a brace drawn with Shift spans only vertically or horizontally", () => {
      expect(constrainGesture(g("brace", 130, 300), true)).toEqual({ x: 100, y: 300 });
      expect(constrainGesture(g("brace", 400, 120), true)).toEqual({ x: 400, y: 100 });
      expect(constrainGesture(g("brace", 130, 300), false)).toEqual({ x: 130, y: 300 });
   });
});
