import { describe, expect, it } from "vitest";
import { arrangeOps, canArrange } from "./arrange";
import { applyOps } from "./ops";
import type { CanvasDoc, CanvasElement } from "./schema";

const rect = (
   id: string,
   x: number,
   y: number,
   w = 100,
   h = 50,
   more: Partial<CanvasElement> = {},
): CanvasElement =>
   ({
      id,
      type: "rect",
      x,
      y,
      w,
      h,
      style: {},
      createdAt: 1,
      createdBy: "user",
      label: id,
      ...more,
   }) as CanvasElement;
const frame = (id: string, x: number, y: number, more: Partial<CanvasElement> = {}) =>
   ({
      id,
      type: "frame",
      x,
      y,
      w: 400,
      h: 300,
      style: {},
      createdAt: 1,
      createdBy: "user",
      name: id,
      ...more,
   }) as CanvasElement;
const arrow = (id: string, from: object, to: object) =>
   ({
      id,
      type: "arrow",
      x: 0,
      y: 0,
      w: 0,
      h: 0,
      style: {},
      createdAt: 1,
      createdBy: "user",
      from,
      to,
      bend: 0,
      heads: "end",
      label: "",
   }) as CanvasElement;
const doc = (...elements: CanvasElement[]): CanvasDoc => ({ version: 1, elements });
const at = (d: CanvasDoc, id: string) => {
   const e = d.elements.find((x) => x.id === id)!;
   return [e.x, e.y];
};
const run = (d: CanvasDoc, ids: string[], how: Parameters<typeof arrangeOps>[2]) =>
   applyOps(d, arrangeOps(d, ids, how)).doc;

describe("arrangeOps: align", () => {
   const d = doc(
      rect("a", 10, 0, 100, 40),
      rect("b", 200, 100, 60, 80),
      rect("c", 50, 300, 200, 20),
   );
   const all = ["a", "b", "c"];

   it("aligns edges and centers to the selection's box", () => {
      expect(all.map((id) => at(run(d, all, { align: "left" }), id)[0])).toEqual([10, 10, 10]);
      // Box 10..260: right edges at 260.
      expect(all.map((id) => at(run(d, all, { align: "right" }), id)[0])).toEqual([160, 200, 60]);
      // Center 135.
      expect(all.map((id) => at(run(d, all, { align: "center" }), id)[0])).toEqual([85, 105, 35]);
      expect(all.map((id) => at(run(d, all, { align: "top" }), id)[1])).toEqual([0, 0, 0]);
      // Box 0..320: middle 160.
      expect(all.map((id) => at(run(d, all, { align: "middle" }), id)[1])).toEqual([140, 120, 150]);
      expect(all.map((id) => at(run(d, all, { align: "bottom" }), id)[1])).toEqual([280, 240, 300]);
   });

   it("moves only on one axis and makes no op for what is already in place", () => {
      const ops = arrangeOps(d, all, { align: "left" });
      expect(ops).toEqual([
         { op: "move", ids: ["b"], dx: -190, dy: 0 },
         { op: "move", ids: ["c"], dx: -40, dy: 0 },
      ]);
   });

   it("needs 2 elements; one alone outside a frame does nothing", () => {
      expect(canArrange(d, ["a"], "align")).toBe(false);
      expect(arrangeOps(d, ["a"], { align: "left" })).toEqual([]);
      expect(canArrange(d, ["a", "b"], "align")).toBe(true);
   });

   it("aligns one element in a frame to the frame, inside its padding", () => {
      const f = doc(frame("f", 0, 0), rect("r", 100, 100, 100, 50, { frameId: "f" }));
      expect(canArrange(f, ["r"], "align")).toBe(true);
      expect(at(run(f, ["r"], { align: "left" }), "r")).toEqual([32, 100]);
      expect(at(run(f, ["r"], { align: "right" }), "r")).toEqual([268, 100]);
      expect(at(run(f, ["r"], { align: "middle" }), "r")).toEqual([100, 125]);
   });

   it("does not align to a collapsed frame (a subcanvas)", () => {
      const f = doc(
         frame("f", 0, 0, { collapsed: true }),
         rect("r", 100, 100, 100, 50, { frameId: "f" }),
      );
      expect(canArrange(f, ["r"], "align")).toBe(false);
   });

   it("moves a selected Group as one", () => {
      const g = doc(
         rect("a", 0, 0, 100, 50, { groups: ["g"] }),
         rect("b", 300, 0, 100, 50, { groups: ["g"] }),
         rect("c", 100, 200),
      );
      // The Group's box is 0..400: its right edge stays, c goes to 300.
      const out = run(g, ["a", "b", "c"], { align: "right" });
      expect([at(out, "a"), at(out, "b"), at(out, "c")]).toEqual([
         [0, 0],
         [300, 0],
         [300, 200],
      ]);
      // One unit (the Group) and nothing else: nothing to align to.
      expect(canArrange(g, ["a", "b"], "align")).toBe(false);
   });

   it("lets a frame carry its members and skips arrows bound to elements", () => {
      const f = doc(
         frame("f", 0, 0),
         rect("in", 50, 50, 100, 50, { frameId: "f" }),
         rect("x", 600, 400),
         arrow("ar", { element: "in" }, { element: "x" }),
      );
      const ops = arrangeOps(f, ["f", "in", "x", "ar"], { align: "top" });
      expect(ops).toEqual([{ op: "move", ids: ["x"], dx: 0, dy: -400 }]);
   });

   it("moves an arrow with loose ends by its box", () => {
      const a = doc(rect("r", 0, 0), arrow("ar", { x: 200, y: 100 }, { x: 300, y: 100 }));
      const out = run(a, ["r", "ar"], { align: "left" });
      const moved = out.elements.find((e) => e.id === "ar") as { from: { x: number } };
      expect(moved.from.x).toBeLessThan(20);
   });
});

describe("arrangeOps: distribute", () => {
   it("keeps the first and last and makes the gaps equal", () => {
      const d = doc(rect("a", 0, 0, 100), rect("b", 120, 0, 50), rect("c", 400, 0, 100));
      // Span 0..500, widths 250: gaps 125.
      const out = run(d, ["c", "a", "b"], { distribute: "x" });
      expect(["a", "b", "c"].map((id) => at(out, id)[0])).toEqual([0, 225, 400]);
   });

   it("works vertically", () => {
      const d = doc(
         rect("a", 0, 0, 100, 40),
         rect("b", 0, 50, 100, 40),
         rect("c", 0, 300, 100, 40),
      );
      const out = run(d, ["a", "b", "c"], { distribute: "y" });
      expect(["a", "b", "c"].map((id) => at(out, id)[1])).toEqual([0, 150, 300]);
   });

   it("needs 3 units", () => {
      const d = doc(rect("a", 0, 0), rect("b", 300, 0));
      expect(canArrange(d, ["a", "b"], "distribute")).toBe(false);
      expect(arrangeOps(d, ["a", "b"], { distribute: "x" })).toEqual([]);
   });
});
