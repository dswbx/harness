import { describe, expect, it } from "vitest";
import { constrainGesture } from "./useBoardGestures";

const g = (tool: "brace" | "icon" | "rect", cx: number, cy: number) => ({
   tool,
   sx: 100,
   sy: 100,
   cx,
   cy,
});

describe("constrainGesture for brace and icon", () => {
   it("a brace drawn with Shift spans only vertically or horizontally", () => {
      expect(constrainGesture(g("brace", 130, 300), true)).toEqual({ x: 100, y: 300 });
      expect(constrainGesture(g("brace", 400, 120), true)).toEqual({ x: 400, y: 100 });
      expect(constrainGesture(g("brace", 130, 300), false)).toEqual({ x: 130, y: 300 });
   });

   it("an icon is always square, Shift or not", () => {
      expect(constrainGesture(g("icon", 150, 120), false)).toEqual({ x: 150, y: 150 });
      expect(constrainGesture(g("icon", 150, 120), true)).toEqual({ x: 150, y: 150 });
      expect(constrainGesture(g("icon", 60, 90), false)).toEqual({ x: 60, y: 60 });
   });
});
