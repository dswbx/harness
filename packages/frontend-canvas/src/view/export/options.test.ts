import { describe, expect, it } from "vitest";
import {
   clampPadding,
   DEFAULT_EXPORT_OPTIONS,
   effectiveOptions,
   exportFileName,
   parseExportOptions,
   parseHex,
   stampedFileName,
   withExtension,
} from "./options";

describe("parseExportOptions", () => {
   it("gives the defaults for nothing stored, bad JSON and non-objects", () => {
      for (const raw of [null, "", "{", "null", "[]", "42", '"png"'])
         expect(parseExportOptions(raw)).toEqual(DEFAULT_EXPORT_OPTIONS);
   });

   it("keeps valid fields and drops bad or unknown ones", () => {
      const raw = JSON.stringify({
         format: "svg",
         ground: "neon",
         color: "#ABC",
         padding: 37,
         scale: 4,
         extra: true,
      });
      expect(parseExportOptions(raw)).toEqual({
         ...DEFAULT_EXPORT_OPTIONS,
         format: "svg",
         color: "#aabbcc",
         padding: 36,
      });
   });

   it("holds padding to its range", () => {
      expect(parseExportOptions('{"padding":1000}').padding).toBe(128);
      expect(parseExportOptions('{"padding":-5}').padding).toBe(0);
      expect(parseExportOptions('{"padding":"8"}').padding).toBe(DEFAULT_EXPORT_OPTIONS.padding);
   });
});

describe("effectiveOptions", () => {
   it("falls back to PNG when SVG is not possible, and to the theme for a transparent JPG", () => {
      const o = {
         ...DEFAULT_EXPORT_OPTIONS,
         format: "svg" as const,
         ground: "transparent" as const,
      };
      expect(effectiveOptions(o, true).format).toBe("svg");
      expect(effectiveOptions(o, false)).toMatchObject({ format: "png", ground: "transparent" });
      expect(effectiveOptions({ ...o, format: "jpeg" }, true)).toMatchObject({
         format: "jpeg",
         ground: "theme",
      });
   });
});

describe("helpers", () => {
   it("parses hex colors", () => {
      expect(parseHex(" #FFF ")).toBe("#ffffff");
      expect(parseHex("12ab3c")).toBe("#12ab3c");
      expect(parseHex("#12ab3")).toBeNull();
      expect(parseHex(7)).toBeNull();
   });

   it("clamps padding to the step", () => {
      expect(clampPadding(6)).toBe(8);
      expect(clampPadding(Number.NaN)).toBeNull();
   });

   it("makes file names", () => {
      expect(exportFileName(undefined)).toBe("canvas-export");
      expect(exportFileName("  ")).toBe("canvas-export");
      expect(exportFileName("Plan: v2/3")).toBe("Plan v2 3");
      expect(withExtension("board.png", "jpeg")).toBe("board.jpg");
      expect(withExtension("", "svg")).toBe("canvas-export.svg");
      expect(stampedFileName("Room board", new Date(2026, 11, 6, 9, 5, 3))).toBe(
         "Room board 2026-12-06 09.05.03",
      );
   });
});
