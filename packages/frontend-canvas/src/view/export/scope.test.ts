import { describe, expect, it } from "vitest";
import { makeFrame } from "../../doc/frames";
import { DEFAULT_STYLE } from "../../doc/look";
import { makeArrow, makeShape } from "../../doc/make";
import type { CanvasDoc, CanvasElement } from "../../doc/schema";
import {
   exportBounds,
   exportElements,
   exportTitle,
   intersect,
   padded,
   vectorBlocker,
   wholePx,
} from "./scope";

const shape = (id: string, x: number, y: number, more: Partial<CanvasElement> = {}) =>
   ({
      ...makeShape("rect", { x, y, w: 100, h: 50 }, DEFAULT_STYLE),
      id,
      ...more,
   }) as CanvasElement;
const arrow = (id: string, from: string, to: string | { x: number; y: number }) =>
   ({
      ...makeArrow({ element: from }, typeof to === "string" ? { element: to } : to, DEFAULT_STYLE),
      id,
   }) as CanvasElement;
const doc = (...elements: CanvasElement[]): CanvasDoc => ({ version: 1, elements });
const ids = (els: readonly CanvasElement[]) => els.map((e) => e.id);

describe("exportElements", () => {
   const a = shape("a", 0, 0);
   const b = shape("b", 200, 0);
   const c = shape("c", 400, 0);
   const ab = arrow("ab", "a", "b");
   const ac = arrow("ac", "a", "c");
   const loose = arrow("loose", "a", { x: 50, y: 300 });
   const d = doc(a, b, c, ab, ac, loose);

   it("takes the whole board when nothing (or nothing that exists) is selected", () => {
      expect(ids(exportElements(d, []))).toEqual(["a", "b", "c", "ab", "ac", "loose"]);
      expect(ids(exportElements(d, ["gone"]))).toEqual(["a", "b", "c", "ab", "ac", "loose"]);
   });

   it("takes arrows whose bound ends are all taken, and selected arrows, in z-order", () => {
      expect(ids(exportElements(d, ["b", "a"]))).toEqual(["a", "b", "ab", "loose"]);
      expect(ids(exportElements(d, ["a", "ac"]))).toEqual(["a", "ac", "loose"]);
      expect(ids(exportElements(d, ["c"]))).toEqual(["c"]);
   });

   it("takes the members of a selected open frame, not those of a collapsed one", () => {
      const f = { ...makeFrame({ x: -10, y: -10, w: 500, h: 300 }), id: "f" };
      const m = shape("m", 0, 0, { frameId: "f" });
      const out = shape("out", 900, 0);
      expect(ids(exportElements(doc(f, m, out), ["f"]))).toEqual(["f", "m"]);
      const folded = { ...f, collapsed: true };
      expect(ids(exportElements(doc(folded, m, out), ["f"]))).toEqual(["f"]);
      // A folded member is never taken, even on the whole board.
      expect(ids(exportElements(doc(folded, m, out), []))).toEqual(["f", "out"]);
   });

   it("leaves pins out", () => {
      const pin = {
         id: "p",
         type: "pin",
         x: 0,
         y: 0,
         w: 0,
         h: 0,
         style: {},
         createdAt: 0,
         createdBy: "user",
         threadId: "t1",
         anchor: { x: 0, y: 0 },
         title: "",
      } as CanvasElement;
      expect(ids(exportElements(doc(a, pin), []))).toEqual(["a"]);
      expect(ids(exportElements(doc(a, pin), ["p"]))).toEqual(["a"]);
   });
});

describe("exportBounds", () => {
   it("is the union of the boxes, in whole px", () => {
      const a = shape("a", 0.4, 10);
      const b = shape("b", 200, 100.2);
      expect(exportBounds(doc(a, b), [a, b])).toEqual({ x: 0, y: 10, w: 300, h: 141 });
      expect(exportBounds(doc(), [])).toBeNull();
   });

   it("cuts a frame member to its frame", () => {
      const f = { ...makeFrame({ x: 0, y: 0, w: 120, h: 60 }), id: "f" };
      const m = shape("m", 50, 20, { frameId: "f" });
      expect(exportBounds(doc(f, m), [m])).toEqual({ x: 50, y: 20, w: 70, h: 40 });
   });
});

describe("box helpers", () => {
   it("pads, cuts and rounds", () => {
      expect(padded({ x: 10, y: 20, w: 100, h: 50 }, 16)).toEqual({ x: -6, y: 4, w: 132, h: 82 });
      expect(intersect({ x: 0, y: 0, w: 10, h: 10 }, { x: 20, y: 0, w: 5, h: 5 }).w).toBe(0);
      expect(wholePx({ x: 1.5, y: -0.5, w: 1, h: 1 })).toEqual({ x: 1, y: -1, w: 2, h: 2 });
   });
});

describe("vectorBlocker", () => {
   it("allows plain shapes, braces and arrows", () => {
      const brace = {
         ...shape("br", 0, 0),
         type: "brace",
         facing: "left",
         label: "",
      } as CanvasElement;
      expect(vectorBlocker([shape("a", 0, 0), brace, arrow("x", "a", "a")])).toBeNull();
   });

   it("refuses labels, icons and other elements, with the reason", () => {
      expect(vectorBlocker([shape("a", 0, 0, { label: "Hi" } as Partial<CanvasElement>)])).toMatch(
         /without labels/,
      );
      expect(vectorBlocker([shape("a", 0, 0, { icon: "star" } as Partial<CanvasElement>)])).toMatch(
         /without labels or icons/,
      );
      const text = makeShape("text", { x: 0, y: 0, w: 0, h: 0 }, DEFAULT_STYLE);
      expect(vectorBlocker([text])).toMatch(/no text, cards or frames/);
      expect(vectorBlocker([])).toBe("Nothing to export");
   });
});

describe("exportTitle", () => {
   it("names the board, one element's type, or the count", () => {
      expect(exportTitle([])).toBe("Export board");
      expect(exportTitle([shape("a", 0, 0)])).toBe("Export rect");
      expect(exportTitle([shape("a", 0, 0), shape("b", 0, 0)])).toBe("Export 2 elements");
   });
});
