import { describe, expect, it } from "vitest";
import type { PinElement } from "../doc/pin";
import type { CanvasDoc, CanvasElement } from "../doc/schema";
import { boxGap, nearbyMarkdown, nearbyOf, whereMarkdown } from "./nearby";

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
      expect(summary(nearbyOf(doc, { x: 700, y: 25 }, undefined, null, 150))).toEqual([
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

describe("nearby in a subcanvas", () => {
   // sub (collapsed, at 0, 0, its card 240 wide) holds m1 and m2 near the origin, linked by an
   // arrow; out lies on the board right next to its card and to m1's box.
   const frame: CanvasElement = {
      ...base,
      id: "sub",
      type: "frame",
      x: 0,
      y: 0,
      w: 600,
      h: 400,
      name: "Later",
      collapsed: true,
   };
   const sdoc: CanvasDoc = {
      version: 1,
      elements: [
         frame,
         { ...rect("m1", 50, 50), frameId: "sub" },
         { ...rect("m2", 2000, 50), frameId: "sub" },
         { ...arrow("m12", "m1", "m2"), frameId: "sub" },
         rect("out", 300, 0),
         arrow("o1", "out", "m1"),
      ],
   };

   it("a pin on a member: only its fellow members, by its own box", () => {
      expect(summary(nearbyOf(sdoc, { element: "m1" }))).toEqual(["m1:pinned", "m2:arrow"]);
   });

   it("a pin on the board: no members of subcanvases, even arrow-linked ones", () => {
      expect(summary(nearbyOf(sdoc, { element: "out" }))).toEqual(["out:pinned", "sub:nearby"]);
      expect(summary(nearbyOf(sdoc, { x: 60, y: 60 }))).toEqual(["sub:nearby", "out:nearby"]);
   });

   it("the context file gives a member's subcanvas, `in` and local coordinates", () => {
      const md = nearbyMarkdown(sdoc, { element: "m2" }, nearbyOf(sdoc, { element: "m2" }));
      expect(md).toContain("subcanvas `sub`");
      expect(md).toContain('`in: "sub"`');
      expect(md).toContain("## `m2` rect (pinned)");
      expect(md).toContain("x 2000, y 50");
      const moved: CanvasDoc = {
         ...sdoc,
         elements: sdoc.elements.map((e) => (e.id === "sub" ? { ...e, x: 1000, y: 500 } : e)),
      };
      const md2 = nearbyMarkdown(moved, { element: "m2" }, nearbyOf(moved, { element: "m2" }));
      expect(md2).toContain("x 1000, y -450");
      expect(md2).not.toContain("`out`");
   });
   it("a pin on a point in the subcanvas: its members, the point in local coordinates", () => {
      expect(summary(nearbyOf(sdoc, { x: 60, y: 60 }, undefined, "sub"))).toEqual([
         "m1:nearby",
         "m2:arrow",
      ]);
      const moved: CanvasDoc = {
         ...sdoc,
         elements: sdoc.elements.map((e) =>
            e.id === "sub" ? { ...e, x: 1000, y: 500 } : e.id === "out" ? e : e,
         ),
      };
      const at = { x: 1060, y: 560 };
      const md = nearbyMarkdown(moved, at, nearbyOf(moved, at, undefined, "sub"), "sub");
      expect(md).toContain("from a pin in the subcanvas, at the point x 60, y 60");
      expect(md).toContain('`in: "sub"`');
      // A frame id that is no subcanvas: the board.
      expect(nearbyMarkdown(sdoc, at, [], "out")).toContain("from a pin on the board");
   });

   it("later messages say where the user is: the open subcanvas, or the board left behind", () => {
      const view = { x: 0, y: 0, w: 800, h: 600 };
      const onBoard = { ...pin, anchor: { element: "out" } } as PinElement;
      const inSub = { ...pin, anchor: { element: "m1" } } as PinElement;
      // A pin on the board, nothing open: nothing to say.
      expect(whereMarkdown(sdoc, onBoard, null, view)).toBeNull();
      // Started on the board, the user now in the subcanvas: put new elements there.
      const open = whereMarkdown(sdoc, onBoard, "sub", view)!;
      expect(open).toContain('pass "in": "sub"');
      expect(open).toContain("pin is on the board");
      expect(open).toContain("put new elements there");
      // Started in the subcanvas, still in it: only the subcanvas.
      expect(whereMarkdown(sdoc, inSub, "sub", view)).not.toContain("pin is");
      // Started in the subcanvas, the user back on the board.
      const left = whereMarkdown(sdoc, inSub, null, view)!;
      expect(left).toContain("No subcanvas is open");
      expect(left).toContain('pin is in subcanvas `sub` "Later"');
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
