import { describe, expect, it } from "vitest";
import {
   BOTTOM_RIGHT_RESERVE,
   DEFAULT_LAYOUT,
   frameOf,
   freeArea,
   MARGIN,
   MIN_H,
   MIN_W,
   parseChatLayout,
   snapSpot,
} from "./layout";

const room = { w: 1600, h: 1000 };

describe("parseChatLayout", () => {
   it("reads nothing stored as the default", () => {
      expect(parseChatLayout(null)).toEqual(DEFAULT_LAYOUT);
   });

   it("reads text that is not a layout as the default", () => {
      for (const raw of ["", "not json", "42", "null", "[]", '"left"'])
         expect(parseChatLayout(raw), raw).toEqual(DEFAULT_LAYOUT);
   });

   it("keeps the valid fields and defaults the rest", () => {
      expect(parseChatLayout('{"spot":"right","w":500}')).toEqual({
         ...DEFAULT_LAYOUT,
         spot: "right",
         w: 500,
      });
      expect(
         parseChatLayout('{"spot":"top","w":-3,"h":"tall","minimized":"yes","extra":1}'),
      ).toEqual(DEFAULT_LAYOUT);
   });

   it("reads back what it stored", () => {
      const l = { spot: "center" as const, w: 480, h: 360, minimized: true };
      expect(parseChatLayout(JSON.stringify(l))).toEqual(l);
   });
});

describe("frameOf", () => {
   it("sits bottom left by default, within the margins", () => {
      expect(frameOf(DEFAULT_LAYOUT, room)).toEqual({
         left: MARGIN,
         top: room.h - MARGIN - DEFAULT_LAYOUT.h,
         width: DEFAULT_LAYOUT.w,
         height: DEFAULT_LAYOUT.h,
      });
   });

   it("keeps the size between the minimum and 60% of the board width, 80% of its height", () => {
      const small = frameOf({ spot: "left", w: 10, h: 10 }, room);
      expect([small.width, small.height]).toEqual([MIN_W, MIN_H]);
      const big = frameOf({ spot: "left", w: 5000, h: 5000 }, room);
      expect([big.width, big.height]).toEqual([room.w * 0.6, room.h * 0.8]);
   });

   it("never reaches the zoom bar and Finder at the bottom right", () => {
      const narrow = { w: 900, h: 800 };
      for (const spot of ["left", "center"] as const) {
         const f = frameOf({ spot, w: 5000, h: 300 }, narrow);
         expect(f.left + f.width, spot).toBeLessThanOrEqual(narrow.w - BOTTOM_RIGHT_RESERVE);
      }
   });

   it("centers at the bottom center, and takes the full height at the right", () => {
      const c = frameOf({ spot: "center", w: 400, h: 300 }, room);
      expect(c.left).toBe((room.w - 400) / 2);
      const r = frameOf({ spot: "right", w: 400, h: 300 }, room);
      expect(r).toEqual({
         left: room.w - MARGIN - 400,
         top: MARGIN,
         width: 400,
         height: room.h - 2 * MARGIN,
      });
   });
});

it("snaps to the third of the board the card is dropped in", () => {
   expect(snapSpot(100, 1200)).toBe("left");
   expect(snapSpot(600, 1200)).toBe("center");
   expect(snapSpot(1100, 1200)).toBe("right");
});

describe("freeArea", () => {
   const room = { w: 1000, h: 800 };
   it("is the whole board without a card", () => {
      expect(freeArea(room, null)).toEqual({ x: 0, y: 0, ...room });
   });
   it("is the largest strip beside or above the card", () => {
      // Bottom left: right of it.
      expect(freeArea(room, { left: 12, top: 268, width: 420, height: 520 })).toEqual({
         x: 432,
         y: 0,
         w: 568,
         h: 800,
      });
      // Right side: left of it.
      expect(freeArea(room, { left: 588, top: 12, width: 400, height: 776 })).toEqual({
         x: 0,
         y: 0,
         w: 588,
         h: 800,
      });
      // A wide low card: above it.
      expect(freeArea(room, { left: 100, top: 600, width: 800, height: 188 })).toEqual({
         x: 0,
         y: 0,
         w: 1000,
         h: 600,
      });
   });
});
