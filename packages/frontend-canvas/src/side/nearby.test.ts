import { describe, expect, it } from "vitest";
import type { CanvasDoc, CanvasElement } from "../doc/schema";
import { boxGap, nearbyMarkdown, nearbyOf } from "./nearby";

const base = { style: {}, createdAt: 1, createdBy: "user" };
const rect = (id: string, x: number, y: number, label = id): CanvasElement => ({
   ...base,
   id,
   type: "rect",
   x,
   y,
   w: 100,
   h: 50,
   label,
});
const arrow = (id: string, from: string, to: string): CanvasElement => ({
   ...base,
   id,
   type: "arrow",
   x: 0,
   y: 0,
   w: 0,
   h: 0,
   from: { element: from },
   to: { element: to },
   bend: 0,
   heads: "end",
   label: "next",
});
const pin: CanvasElement = {
   ...base,
   id: "p",
   type: "pin",
   x: 0,
   y: 0,
   w: 24,
   h: 24,
   threadId: "side-1",
   anchor: { x: 0, y: 0 },
   title: "Old chat",
};

// a at the origin; b 400 px right of a; far 2000 px away, but an arrow links it to b; lone far away.
const doc: CanvasDoc = {
   version: 1,
   elements: [
      rect("a", 0, 0),
      rect("b", 500, 0),
      rect("far", 3000, 0),
      rect("lone", 0, 3000),
      arrow("ab", "a", "b"),
      arrow("bfar", "b", "far"),
      pin,
   ],
};

const summary = (items: ReturnType<typeof nearbyOf>) => items.map((i) => `${i.el.id}:${i.why}`);

describe("boxGap", () => {
   it("is 0 for touching boxes and the straight or corner distance otherwise", () => {
      const a = { x: 0, y: 0, w: 10, h: 10 };
      expect(boxGap(a, { x: 10, y: 0, w: 5, h: 5 })).toBe(0);
      expect(boxGap(a, { x: 20, y: 2, w: 5, h: 5 })).toBe(10);
      expect(boxGap(a, { x: 13, y: 14, w: 5, h: 5 })).toBe(5);
   });
});

describe("nearbyOf", () => {
   it("on an element: the element, its neighbours by distance, then arrow neighbours", () => {
      expect(summary(nearbyOf(doc, { element: "a" }))).toEqual([
         "a:pinned",
         "b:nearby",
         "far:arrow",
      ]);
   });

   it("on a point: elements within the radius, nearest first; never arrows or pins", () => {
      expect(summary(nearbyOf(doc, { x: 700, y: 25 }))).toEqual([
         "b:nearby",
         "a:nearby",
         "far:arrow",
      ]);
      expect(summary(nearbyOf(doc, { x: 700, y: 25 }, undefined, 150))).toEqual([
         "b:nearby",
         "a:arrow",
         "far:arrow",
      ]);
   });

   it("on an area: the elements inside it first", () => {
      const items = nearbyOf(doc, { area: { x: -10, y: 2900, w: 200, h: 200 } });
      expect(summary(items)).toEqual(["lone:in area"]);
   });

   it("an empty spot or a gone element gives nothing", () => {
      expect(nearbyOf(doc, { x: 9000, y: 9000 })).toEqual([]);
      expect(nearbyOf(doc, { element: "gone" })).toEqual([]);
   });

   it("uses a text's measured size", () => {
      const sizes = new Map([["lone", { w: 300, h: 50 }]]);
      const tdoc: CanvasDoc = {
         ...doc,
         elements: doc.elements.map((e) =>
            e.id === "lone"
               ? ({
                    ...(e as object),
                    type: "text",
                    text: "",
                    fontSize: 16,
                    weight: "normal",
                    align: "start",
                 } as CanvasElement)
               : e,
         ),
      };
      expect(nearbyOf(tdoc, { x: 800, y: 3025 })).toEqual([]);
      expect(summary(nearbyOf(tdoc, { x: 800, y: 3025 }, sizes))).toEqual(["lone:nearby"]);
   });
});

describe("nearbyMarkdown", () => {
   it("names the pin's place, each element with why it is listed, and its arrows", () => {
      const md = nearbyMarkdown(doc, { element: "a" }, nearbyOf(doc, { element: "a" }));
      expect(md).toContain("to the element `a` (rect)");
      expect(md).toContain("## `a` rect (pinned)");
      expect(md).toContain("## `far` rect (arrow)");
      expect(md).toContain('- Arrow `ab` label "next" to `b` (rect "b")');
      expect(md).toContain("canvas_get");
   });

   it("says when nothing is near", () => {
      const md = nearbyMarkdown(doc, { x: 9000, y: 9000 }, []);
      expect(md).toContain("at the point x 9000, y 9000");
      expect(md).toContain("Nothing is on the board within 600 px");
   });
});
