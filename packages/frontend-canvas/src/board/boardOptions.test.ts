import { describe, expect, it } from "vitest";
import { DEFAULT_BOARD_OPTIONS, parseBoardOptions } from "./boardOptions";
import { snapPoint, snapV } from "./snap";

describe("parseBoardOptions", () => {
   it("nothing stored: the defaults", () => {
      expect(parseBoardOptions(null)).toEqual(DEFAULT_BOARD_OPTIONS);
      expect(DEFAULT_BOARD_OPTIONS).toMatchObject({
         background: "blank",
         gridSize: 16,
         snap: false,
         showResolved: false,
         closeSideOnOutside: true,
         zoomedOut: "dot",
         taskLinks: true,
         linearLabels: false,
         highlightEdits: true,
         wheel: "pan",
         onOpen: "restore",
      });
   });

   it("a partial object keeps the defaults for the rest", () => {
      expect(parseBoardOptions('{"snap":true,"gridSize":32}')).toEqual({
         ...DEFAULT_BOARD_OPTIONS,
         snap: true,
         gridSize: 32,
      });
   });

   it("ignores unknown fields and bad values, keeps the good ones", () => {
      const o = parseBoardOptions(
         '{"future":1,"background":"hexes","gridSize":12,"wheel":"zoom","minimap":"yes","taskLinks":false}',
      );
      expect(o).toEqual({ ...DEFAULT_BOARD_OPTIONS, wheel: "zoom", taskLinks: false });
      expect(o).not.toHaveProperty("future");
   });

   it("minimap size: missing (an older build's options) is the default, out of bounds is clamped", () => {
      expect(parseBoardOptions(JSON.stringify({ minimap: true })).minimapSize).toEqual({
         w: 288,
         h: 160,
      });
      expect(
         parseBoardOptions(JSON.stringify({ minimapSize: { w: 5000, h: 10 } })).minimapSize,
      ).toEqual({
         w: 640,
         h: 100,
      });
      expect(parseBoardOptions(JSON.stringify({ minimapSize: { w: "x" } })).minimapSize).toEqual({
         w: 288,
         h: 160,
      });
   });

   it("close side chat on outside click: on in older options without it, off when stored off", () => {
      expect(parseBoardOptions('{"showResolved":true}').closeSideOnOutside).toBe(true);
      expect(parseBoardOptions('{"closeSideOnOutside":false}').closeSideOnOutside).toBe(false);
      expect(parseBoardOptions('{"closeSideOnOutside":"no"}').closeSideOnOutside).toBe(true);
   });

   it("garbage reads as the defaults", () => {
      for (const raw of ["{", "[]", "3", '"x"', "null", ""])
         expect(parseBoardOptions(raw)).toEqual(DEFAULT_BOARD_OPTIONS);
   });
});

describe("snap helpers", () => {
   it("rounds to the grid, or leaves values alone without one", () => {
      expect(snapV(25, 16)).toBe(32);
      expect(snapV(23, null)).toBe(23);
      expect(snapPoint({ x: 9, y: 7 }, 8)).toEqual({ x: 8, y: 8 });
   });
});
