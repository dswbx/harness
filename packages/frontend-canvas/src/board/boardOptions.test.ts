import { describe, expect, it } from "vitest";
import { DEFAULT_BOARD_OPTIONS, parseBoardOptions } from "./boardOptions";
import { snapPoint, snapSpan, snapV } from "./snap";

describe("parseBoardOptions", () => {
   it("nothing stored: the defaults", () => {
      expect(parseBoardOptions(null)).toEqual(DEFAULT_BOARD_OPTIONS);
      expect(DEFAULT_BOARD_OPTIONS).toMatchObject({
         background: "blank",
         gridSize: 16,
         snap: false,
         showResolved: false,
         zoomedOut: "dot",
         taskLinks: true,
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
      expect(snapSpan(5, 20, 16)).toEqual({ x: 0, w: 32 });
      expect(snapSpan(5, 2, 16)).toEqual({ x: 0, w: 16 });
   });
});
