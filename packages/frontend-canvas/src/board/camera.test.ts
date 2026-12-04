import { describe, expect, it } from "vitest";
import { panToShow } from "./camera";

describe("panToShow", () => {
   const room = { x: 0, y: 0, w: 1000, h: 600 };
   const cam = { x: 0, y: 0, zoom: 1 };

   it("does not pan when the boxes are on screen", () => {
      expect(panToShow(cam, [{ x: 100, y: 100, w: 280, h: 132 }], room, 48)).toBeNull();
      expect(panToShow(cam, [], room, 48)).toBeNull();
   });

   it("centers boxes off screen in the room, at the same zoom", () => {
      const zoomed = { x: 50, y: 20, zoom: 0.5 };
      const box = { x: -2000, y: 100, w: 280, h: 132 };
      const next = panToShow(zoomed, [box], room, 48);
      expect(next?.zoom).toBe(0.5);
      // The box's middle lands on the room's middle.
      const midX = (box.x + box.w / 2) * 0.5 + next!.x;
      const midY = (box.y + box.h / 2) * 0.5 + next!.y;
      expect(midX).toBeCloseTo(500);
      expect(midY).toBeCloseTo(300);
   });

   it("pans a box that is partly hidden or inside the padding", () => {
      expect(panToShow(cam, [{ x: 900, y: 100, w: 280, h: 132 }], room, 48)).not.toBeNull();
      expect(panToShow(cam, [{ x: 20, y: 100, w: 100, h: 100 }], room, 48)).not.toBeNull();
   });

   it("uses the free part of the board (a room that does not start at 0)", () => {
      const free = { x: 400, y: 0, w: 600, h: 600 };
      expect(panToShow(cam, [{ x: 100, y: 100, w: 100, h: 100 }], free, 0)).toEqual({
         x: 550,
         y: 150,
         zoom: 1,
      });
   });
});
