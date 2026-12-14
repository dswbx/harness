import { describe, expect, it } from "vitest";
import v1Tasks from "./fixtures/v1-tasks.json?raw";
import {
   arrowBounds,
   arrowGeo,
   arrowGeometry,
   bendFromHandle,
   bendFromPoint,
   constrainSquare,
   hitTest,
   liveBox,
   lockAxis,
   resolveEnd,
   snapAngle,
} from "./geometry";
import { parse } from "./parse";
import { type ArrowElement, type CanvasDoc, type CanvasElement, TASK_CARD_LIMITS } from "./schema";

const shape = (
   id: string,
   type: "rect" | "ellipse",
   x: number,
   y: number,
   w: number,
   h: number,
): CanvasElement => ({
   id,
   type,
   x,
   y,
   w,
   h,
   style: {},
   createdAt: 1,
   createdBy: "user",
   label: "",
});

const arrow = (from: ArrowElement["from"], to: ArrowElement["to"], bend = 0): ArrowElement => ({
   id: "a",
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
   bend,
   heads: "end",
   label: "",
});

// A rect at 0..100 x 0..100 and an ellipse at 300..400 x 0..100, on one line.
const doc: CanvasDoc = {
   version: 1,
   elements: [shape("r", "rect", 0, 0, 100, 100), shape("e", "ellipse", 300, 0, 100, 100)],
};

const close = (p: { x: number; y: number }, x: number, y: number) => {
   expect(p.x).toBeCloseTo(x, 5);
   expect(p.y).toBeCloseTo(y, 5);
};

describe("arrow geometry", () => {
   it("clips bound ends to the outline, with a 6 px gap", () => {
      const g = arrowGeo(doc, arrow({ element: "r" }, { element: "e" }), 2);
      close(g.a, 106, 50); // the rect's right side
      close(g.b, 294, 50); // the ellipse's left point
      expect(g.path).toBe("M 106 50 L 294 50");
   });

   it("clips to an ellipse along the line to its center", () => {
      // From a point up and left of the ellipse: the end is on the ellipse (plus gap), not its box.
      const g = arrowGeo(doc, arrow({ x: 250, y: -50 }, { element: "e" }), 2);
      const c = { x: 350, y: 50 };
      const r = 50 + 6;
      expect(((g.b.x - c.x) / r) ** 2 + ((g.b.y - c.y) / r) ** 2).toBeCloseTo(1, 5);
      // On the line from the start to the center: a 45° line.
      expect(g.b.x - 250).toBeCloseTo(g.b.y + 50, 5);
   });

   it("keeps loose ends where they are", () => {
      const g = arrowGeo(doc, arrow({ x: 10, y: 200 }, { x: 110, y: 200 }), 2);
      close(g.a, 10, 200);
      close(g.b, 110, 200);
      close(g.mid, 60, 200);
   });

   it("bends through a point `bend` px off the middle", () => {
      const g = arrowGeo(doc, arrow({ x: 0, y: 200 }, { x: 100, y: 200 }, 40), 2);
      // Perpendicular of a left-to-right line points down (+y).
      close(g.mid, 50, 240);
      expect(g.path.startsWith("M 0 200 Q ")).toBe(true);
      // The quadratic curve passes through mid at t = 0.5.
      const at = (t: number) => ({
         x: (1 - t) ** 2 * g.a.x + 2 * (1 - t) * t * g.ctrl.x + t ** 2 * g.b.x,
         y: (1 - t) ** 2 * g.a.y + 2 * (1 - t) * t * g.ctrl.y + t ** 2 * g.b.y,
      });
      close(at(0.5), 50, 240);
   });

   it("draws heads at the ends the arrow asks for", () => {
      const ends = [
         { kind: "point" as const, p: { x: 0, y: 0 } },
         { kind: "point" as const, p: { x: 100, y: 0 } },
      ];
      const heads = (h: ArrowElement["heads"]) =>
         arrowGeometry(ends[0]!, ends[1]!, { bend: 0, heads: h }, 2).heads.split("M").length - 1;
      expect(heads("none")).toBe(0);
      expect(heads("end")).toBe(1);
      expect(heads("start")).toBe(1);
      expect(heads("both")).toBe(2);
      // The end head's tip is the end point.
      expect(arrowGeometry(ends[0]!, ends[1]!, { bend: 0, heads: "end" }, 2).heads).toContain(
         "L 100 0",
      );
   });

   it("an end inside its own element, or bound to a missing one, does not break", () => {
      expect(resolveEnd(doc, { element: "gone" })).toEqual({ kind: "point", p: { x: 0, y: 0 } });
      const g = arrowGeo(doc, arrow({ element: "r" }, { x: 50, y: 50 }), 2);
      close(g.a, 50, 50);
   });

   it("a text uses its measured size over the document's; other elements are w×h", () => {
      const sizes = new Map([["r", { w: 200, h: 100 }]]);
      // A rect is drawn at exactly w×h: a size it once had (undone resize) is not used.
      expect(liveBox(doc.elements[0]!, sizes)).toEqual({ x: 0, y: 0, w: 100, h: 100 });
      const e = doc.elements[0]!;
      const t = {
         ...(e as object),
         type: "text",
         text: "",
         fontSize: 16,
         weight: "normal",
         align: "start",
      } as CanvasElement;
      const tdoc: CanvasDoc = { ...doc, elements: [t, ...doc.elements.slice(1)] };
      expect(liveBox(t, sizes)).toEqual({ x: 0, y: 0, w: 200, h: 100 });
      const g = arrowGeo(tdoc, arrow({ element: "r" }, { element: "e" }), 2, sizes);
      close(g.a, 206, 50);
   });

   it("bounds cover the curve", () => {
      const g = arrowGeo(doc, arrow({ x: 0, y: 200 }, { x: 100, y: 200 }, 40), 2);
      expect(arrowBounds(g)).toEqual({ x: 0, y: 200, w: 100, h: 40 });
   });
});

describe("bendFromPoint", () => {
   it("is the signed distance from the straight line, 0 near it", () => {
      const a = { x: 0, y: 0 };
      const b = { x: 100, y: 0 };
      expect(bendFromPoint(a, b, { x: 50, y: 30 })).toBe(30);
      expect(bendFromPoint(a, b, { x: 50, y: -30 })).toBe(-30);
      expect(bendFromPoint(a, b, { x: 50, y: 4 })).toBe(0);
   });
});

describe("step route", () => {
   const step = (from: ArrowElement["from"], to: ArrowElement["to"], bend = 0): ArrowElement => ({
      ...arrow(from, to, bend),
      route: "step",
   });
   // A rect at 0..100 x 0..100 and one at 300..400 x 200..300: wider apart than tall.
   const zdoc: CanvasDoc = {
      version: 1,
      elements: [shape("r", "rect", 0, 0, 100, 100), shape("s", "rect", 300, 200, 100, 100)],
   };

   it("leaves the right side, crosses at halfway, enters the left side", () => {
      const g = arrowGeo(zdoc, step({ element: "r" }, { element: "s" }), 2);
      close(g.a, 106, 50);
      close(g.b, 294, 250);
      expect(g.step?.axis).toBe("x");
      expect(g.step?.pts).toEqual([
         { x: 106, y: 50 },
         { x: 200, y: 50 },
         { x: 200, y: 250 },
         { x: 294, y: 250 },
      ]);
      close(g.mid, 200, 150);
      expect(g.path).toContain(" Q 200 50 200 62");
      // The head points along the last segment: its tip at b, its back to the left.
      expect(g.heads).toContain("L 294 250");
      expect(arrowBounds(g)).toEqual({ x: 106, y: 50, w: 188, h: 200 });
   });

   it("uses top and bottom when the ends are further apart vertically", () => {
      const tall: CanvasDoc = {
         version: 1,
         elements: [shape("r", "rect", 0, 0, 100, 100), shape("s", "rect", 60, 300, 100, 100)],
      };
      const g = arrowGeo(tall, step({ element: "r" }, { element: "s" }), 2);
      expect(g.step?.axis).toBe("y");
      close(g.a, 50, 106);
      close(g.b, 110, 294);
   });

   it("is one straight segment when the ends line up", () => {
      const g = arrowGeo(doc, step({ element: "r" }, { element: "e" }), 2);
      expect(g.step?.pts).toHaveLength(2);
      expect(g.path).not.toContain("Q");
   });

   it("moves the middle segment by bend, held between the ends", () => {
      const g = arrowGeo(zdoc, step({ element: "r" }, { element: "s" }, -40), 2);
      expect(g.step?.pts[1]).toEqual({ x: 160, y: 50 });
      const far = arrowGeo(zdoc, step({ element: "r" }, { element: "s" }, 500), 2);
      expect(far.step?.pts).toEqual([
         { x: 106, y: 50 },
         { x: 294, y: 50 },
         { x: 294, y: 250 },
      ]);
      expect(bendFromHandle(g, { x: 160, y: 999 })).toBe(-40);
      expect(bendFromHandle(g, { x: 203, y: 0 })).toBe(0);
      expect(bendFromHandle(g, { x: 900, y: 0 })).toBe(94);
   });

   it("draws a straight line when the boxes overlap on both axes", () => {
      const over: CanvasDoc = {
         version: 1,
         elements: [shape("r", "rect", 0, 0, 100, 100), shape("s", "rect", 50, 40, 100, 100)],
      };
      const g = arrowGeo(over, step({ element: "r" }, { element: "s" }), 2);
      expect(g.step).toBeUndefined();
      expect(g.path).toMatch(/^M [\d.]+ [\d.]+ L [\d.]+ [\d.]+$/);
   });

   it("loads a board without route as before", () => {
      const g = arrowGeo(zdoc, arrow({ element: "r" }, { element: "s" }), 2);
      expect(g.step).toBeUndefined();
      expect(g.path).toMatch(/^M [\d.]+ [\d.]+ L/);
   });
});

describe("hitTest", () => {
   it("finds the top-most bindable element, with ellipses hit by their shape", () => {
      const over: CanvasDoc = {
         version: 1,
         elements: [...doc.elements, shape("top", "rect", 50, 0, 100, 100)],
      };
      expect(hitTest(over, { x: 60, y: 50 })).toBe("top");
      expect(hitTest(over, { x: 20, y: 50 })).toBe("r");
      expect(hitTest(over, { x: 60, y: 50 }, new Set(["top"]))).toBe("r");
      // The ellipse's box corner is outside the ellipse.
      expect(hitTest(doc, { x: 305, y: 5 })).toBeNull();
      expect(hitTest(doc, { x: 350, y: 50 })).toBe("e");
      expect(hitTest(doc, { x: 200, y: 50 })).toBeNull();
   });

   it("skips arrows and pins", () => {
      const withArrow: CanvasDoc = {
         version: 1,
         elements: [
            ...doc.elements,
            { ...arrow({ x: 0, y: 0 }, { x: 100, y: 100 }), w: 100, h: 100 },
         ],
      };
      expect(hitTest(withArrow, { x: 20, y: 50 })).toBe("r");
   });
});

describe("shift constraints", () => {
   it("constrainSquare keeps the quadrant and the longer side", () => {
      expect(constrainSquare({ x: 10, y: 10 }, { x: 50, y: 30 })).toEqual({ x: 50, y: 50 });
      expect(constrainSquare({ x: 10, y: 10 }, { x: -20, y: 15 })).toEqual({ x: -20, y: 40 });
      expect(constrainSquare({ x: 0, y: 0 }, { x: 5, y: -40 })).toEqual({ x: 40, y: -40 });
   });

   it("snapAngle snaps to 15 degree steps and keeps the length", () => {
      const h = snapAngle({ x: 0, y: 0 }, { x: 100, y: 3 });
      expect(h.x).toBeCloseTo(Math.hypot(100, 3));
      expect(h.y).toBeCloseTo(0);
      const v = snapAngle({ x: 0, y: 0 }, { x: 3, y: 100 });
      expect(v.x).toBeCloseTo(0);
      expect(v.y).toBeCloseTo(Math.hypot(100, 3));
      const p = snapAngle({ x: 10, y: 10 }, { x: 110, y: 105 }, 45);
      expect(p.x - 10).toBeCloseTo(p.y - 10);
      expect(Math.hypot(p.x - 10, p.y - 10)).toBeCloseTo(Math.hypot(100, 95));
      expect(snapAngle({ x: 1, y: 1 }, { x: 1, y: 1 })).toEqual({ x: 1, y: 1 });
   });

   it("lockAxis pins to the dominant axis", () => {
      expect(lockAxis({ x: 0, y: 0 }, { x: 30, y: 10 })).toEqual({ x: 30, y: 0 });
      expect(lockAxis({ x: 0, y: 0 }, { x: -5, y: 40 })).toEqual({ x: 0, y: 40 });
   });
});

describe("task cards saved outside the limits (v1-tasks fixture: 280×132)", () => {
   const r = parse(v1Tasks);
   if (!r.ok) throw new Error(r.error);
   const doc = r.doc;
   const H = TASK_CARD_LIMITS.maxH;

   it("their box is the drawn (clamped) box, the document keeps its size", () => {
      const task1 = doc.elements.find((e) => e.id === "task1")!;
      expect(task1).toMatchObject({ w: 280, h: 132 });
      expect(liveBox(task1)).toEqual({ x: 200, y: 0, w: 280, h: H });
      expect(resolveEnd(doc, { element: "task1" })).toEqual({
         kind: "box",
         box: { x: 200, y: 0, w: 280, h: H },
         ellipse: false,
      });
   });

   it("a dependency line ends at the drawn card edges", () => {
      // task1 (200..480) and task2 (540..820), both drawn 64 high: a level line at y 32.
      const geo = arrowGeometry(
         resolveEnd(doc, { element: "task1" }),
         resolveEnd(doc, { element: "task2" }),
         { bend: 0, heads: "end" },
         2,
      );
      expect(geo.a).toEqual({ x: 486, y: H / 2 });
      expect(geo.b).toEqual({ x: 534, y: H / 2 });
   });

   it("hitTest finds a card only inside its drawn box", () => {
      expect(hitTest(doc, { x: 300, y: 30 })).toBe("task1");
      // Inside the saved 280×132 box, below the drawn card.
      expect(hitTest(doc, { x: 300, y: 110 })).toBeNull();
   });
});
