import { describe, expect, it } from "vitest";
import { linesHeight, normalizeRuns, plainOf, runsOf, textBoldPatch, textFieldOf } from "./runs";
import type { CanvasElement } from "./schema";

const base = { x: 0, y: 0, w: 100, h: 50, style: {}, createdAt: 1, createdBy: "user" };
const rect = (label: string, runs?: unknown): CanvasElement =>
   ({ ...base, id: "r", type: "rect", label, ...(runs ? { runs } : {}) }) as CanvasElement;

describe("textFieldOf", () => {
   it("names the plain field, undefined for other types", () => {
      expect(textFieldOf({ type: "text" })).toBe("text");
      for (const type of ["rect", "ellipse", "arrow", "brace", "icon"])
         expect(textFieldOf({ type })).toBe("label");
      for (const type of ["frame", "link", "note", "task", "mystery"])
         expect(textFieldOf({ type })).toBeUndefined();
   });
});

describe("runsOf", () => {
   const runs = [{ text: "Map " }, { text: "key", bold: true }];
   it("gives runs whose texts joined equal the plain field", () => {
      expect(runsOf(rect("Map key", runs))).toEqual(runs);
   });
   it("ignores runs that do not match (an older build edited the text)", () => {
      expect(runsOf(rect("Map keys", runs))).toBeUndefined();
      expect(runsOf(rect("map key", runs))).toBeUndefined();
      expect(runsOf(rect("Map ", runs))).toBeUndefined();
   });
   it("is undefined without runs, empty runs, bad runs or on other types", () => {
      expect(runsOf(rect("Map key"))).toBeUndefined();
      expect(runsOf(rect("", []))).toBeUndefined();
      expect(runsOf(rect("ab", [{ text: 1 }]))).toBeUndefined();
      expect(runsOf(rect("ab", "ab"))).toBeUndefined();
      const frame = { ...base, id: "f", type: "frame", name: "Map key", runs } as CanvasElement;
      expect(runsOf(frame)).toBeUndefined();
   });
   it("reads a text element by its text", () => {
      const t = {
         ...base,
         id: "t",
         type: "text",
         text: "ab",
         fontSize: 22,
         weight: "normal",
         align: "start",
         runs: [{ text: "a" }, { text: "b", italic: true }],
      } as CanvasElement;
      expect(runsOf(t)).toHaveLength(2);
   });
});

describe("normalizeRuns", () => {
   it("merges neighbors with equal marks, drops empty runs and false marks", () => {
      expect(
         normalizeRuns([
            { text: "a", bold: true },
            { text: "", italic: true },
            { text: "b", bold: true, italic: false },
            { text: "c" },
            { text: "d", size: "l" },
            { text: "e", size: "l" },
         ]),
      ).toEqual([{ text: "ab", bold: true }, { text: "c" }, { text: "de", size: "l" }]);
   });
   it("is undefined when no run has a mark", () => {
      expect(normalizeRuns([{ text: "a" }, { text: "b", bold: false }])).toBeUndefined();
      expect(normalizeRuns([])).toBeUndefined();
      expect(normalizeRuns(undefined)).toBeUndefined();
   });
   it("keeps the text: the joined texts do not change", () => {
      const runs = [{ text: "a", bold: true }, { text: "b" }, { text: "c", bold: true }];
      expect(plainOf(normalizeRuns(runs)!)).toBe("abc");
   });
   it("does not change its input", () => {
      const runs = [
         { text: "a", bold: true },
         { text: "b", bold: true },
      ];
      normalizeRuns(runs);
      expect(runs).toEqual([
         { text: "a", bold: true },
         { text: "b", bold: true },
      ]);
   });
});

describe("textBoldPatch", () => {
   it("all bold: weight bold, no run carries bold", () => {
      expect(
         textBoldPatch(
            [
               { text: "a", bold: true },
               { text: "b", bold: true, italic: true },
            ],
            "normal",
         ),
      ).toEqual({ weight: "bold", runs: [{ text: "a" }, { text: "b", italic: true }] });
   });
   it("all bold and nothing else: no runs at all", () => {
      expect(textBoldPatch([{ text: "ab", bold: true }], "normal")).toEqual({
         weight: "bold",
         runs: undefined,
      });
   });
   it("some bold: weight normal, runs carry bold", () => {
      expect(textBoldPatch([{ text: "a", bold: true }, { text: "b" }], "bold")).toEqual({
         weight: "normal",
         runs: [{ text: "a", bold: true }, { text: "b" }],
      });
   });
   it("none bold: weight normal, plain text stays plain", () => {
      expect(textBoldPatch([{ text: "ab" }], "bold")).toEqual({
         weight: "normal",
         runs: undefined,
      });
   });
   it("no text: the weight stays", () => {
      expect(textBoldPatch([], "bold")).toEqual({ weight: "bold", runs: undefined });
   });
});

describe("linesHeight", () => {
   it("is one line per line break at the base size without runs", () => {
      expect(linesHeight("a\nb", undefined, 20)).toBeCloseTo(20 * 1.35 * 2);
   });
   it("takes the largest run per line", () => {
      // xl = 44px on line 2 only.
      const runs = [{ text: "ab\n" }, { text: "c", size: "xl" as const }];
      expect(linesHeight("ab\nc", runs, 20)).toBeCloseTo((20 + 44) * 1.35);
   });
});
