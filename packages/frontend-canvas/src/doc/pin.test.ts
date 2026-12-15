import { describe, expect, it } from "vitest";
import { applyOps } from "./ops";
import { parseValue } from "./parse";
import { makePin, moveMarkerOps, PIN_SIZE, pinBox, pinSpace, pinSpot } from "./pin";
import type { CanvasDoc, CanvasElement } from "./schema";

const r1: CanvasElement = {
   id: "r1",
   type: "rect",
   x: 100,
   y: 100,
   w: 200,
   h: 80,
   style: {},
   createdAt: 1,
   createdBy: "user",
   label: "Bike trip",
};
const doc: CanvasDoc = { version: 1, elements: [r1] };
const find = (d: CanvasDoc, id: string) => {
   const el = d.elements.find((e) => e.id === id);
   if (el?.type !== "pin") throw new Error(`no pin ${id}`);
   return el;
};

describe("pins", () => {
   it("a new pin is a valid element at its anchor's spot", () => {
      const pin = makePin(doc, { element: "r1" }, "side-1", "Which tent?");
      expect(parseValue({ version: 1, elements: [r1, pin] }).ok).toBe(true);
      expect(pinSpot(doc, pin)).toEqual({ x: 300, y: 100 });
      expect({ x: pin.x, y: pin.y, w: pin.w }).toEqual({ x: 300, y: 100 - PIN_SIZE, w: PIN_SIZE });
      const area = makePin(doc, { area: { x: 0, y: 0, w: 50, h: 40 } }, "side-2", "");
      expect(pinSpot(doc, area)).toEqual({ x: 50, y: 0 });
      expect(pinSpot(doc, makePin(doc, { x: 7, y: 9 }, "side-3", ""))).toEqual({ x: 7, y: 9 });
   });

   it("create is undone by its inverse", () => {
      const pin = makePin(doc, { x: 5, y: 5 }, "side-1", "");
      const r = applyOps(doc, [{ op: "create", element: pin }]);
      expect(r.doc.elements.map((e) => e.id)).toEqual(["r1", pin.id]);
      expect(applyOps(r.doc, r.inverse).doc).toEqual(doc);
   });

   it("a pin on an element follows it; deleted, the pin stays where the element was", () => {
      const pin = makePin(doc, { element: "r1" }, "side-1", "");
      const d0 = applyOps(doc, [{ op: "create", element: pin }]).doc;
      const moved = applyOps(d0, [{ op: "move", ids: ["r1"], dx: 50, dy: 10 }]).doc;
      expect(pinSpot(moved, find(moved, pin.id))).toEqual({ x: 350, y: 110 });
      expect(pinBox(moved, find(moved, pin.id))).toEqual({ x: 350, y: 86, w: 24, h: 24 });
      const del = applyOps(moved, [{ op: "delete", ids: ["r1"] }]);
      const loose = find(del.doc, pin.id);
      expect(loose.anchor).toEqual({ x: 250, y: 150 });
      const back = applyOps(del.doc, del.inverse).doc;
      expect(back).toEqual(moved);
   });

   it("a pin whose element is gone from a hand-edited file stays at its own place", () => {
      const pin = { ...makePin(doc, { element: "r1" }, "side-1", ""), anchor: { element: "x" } };
      expect(pinSpot(doc, pin)).toEqual({ x: pin.x, y: pin.y + pin.h });
   });

   it("the schema wants a thread id", () => {
      const pin = { ...makePin(doc, { x: 0, y: 0 }, "side-1", ""), threadId: "" };
      expect(parseValue({ version: 1, elements: [pin] }).ok).toBe(false);
   });
});

describe("pins in a subcanvas", () => {
   const base = { style: {}, createdAt: 1, createdBy: "user" };
   const sdoc: CanvasDoc = {
      version: 1,
      elements: [
         {
            ...base,
            id: "f",
            type: "frame",
            x: 0,
            y: 0,
            w: 600,
            h: 400,
            name: "F",
            collapsed: true,
         },
         { ...base, id: "m", type: "rect", x: 50, y: 50, w: 100, h: 40, label: "M", frameId: "f" },
         r1,
      ],
   };

   it("a pin made on a point or an area in it keeps the subcanvas; one on an element does not", () => {
      const onPoint = makePin(sdoc, { x: 300, y: 200 }, "s1", "t", undefined, "f");
      expect(onPoint.frameId).toBe("f");
      expect(parseValue({ ...sdoc, elements: [...sdoc.elements, onPoint] }).ok).toBe(true);
      expect(makePin(sdoc, { element: "m" }, "s2", "t", undefined, "f").frameId).toBeUndefined();
      expect(makePin(sdoc, { x: 300, y: 200 }, "s3", "t").frameId).toBeUndefined();
   });

   it("is in the subcanvas, on its card when closed and at its place when open", () => {
      const onPoint = makePin(sdoc, { x: 300, y: 200 }, "s1", "t", undefined, "f");
      const onMember = makePin(sdoc, { element: "m" }, "s2", "t", undefined, "f");
      const onBoard = makePin(sdoc, { element: "r1" }, "s3", "t");
      expect(pinSpace(sdoc, onPoint)).toBe("f");
      expect(pinSpace(sdoc, onMember)).toBe("f");
      expect(pinSpace(sdoc, onBoard)).toBeNull();
      // Closed: both on the card's top right.
      const card = pinSpot(sdoc, onMember);
      expect(pinSpot(sdoc, onPoint)).toEqual(card);
      // Open: at the point, and at the member's top right.
      expect(pinSpot(sdoc, onPoint, undefined, "f")).toEqual({ x: 300, y: 200 });
      expect(pinSpot(sdoc, onMember, undefined, "f")).toEqual({ x: 150, y: 50 });
      // A plain frame: the pin is on the board, at its point.
      const plain = {
         ...sdoc,
         elements: sdoc.elements.map((e) => (e.id === "f" ? { ...e, collapsed: undefined } : e)),
      } as CanvasDoc;
      expect(pinSpace(plain, onPoint)).toBeNull();
      expect(pinSpot(plain, onPoint)).toEqual({ x: 300, y: 200 });
   });
});

describe("dragging a pin", () => {
   it("moves a pin on a point, anchor and box; undo puts it back; one on an element stays", () => {
      const pin = makePin(doc, { x: 5, y: 5 }, "side-1", "");
      const d0 = applyOps(doc, [{ op: "create", element: pin }]).doc;
      const moved = applyOps(d0, moveMarkerOps(pin, 20, 10));
      expect(find(moved.doc, pin.id)).toMatchObject({ anchor: { x: 25, y: 15 }, x: pin.x + 20 });
      expect(pinSpot(moved.doc, find(moved.doc, pin.id))).toEqual({ x: 25, y: 15 });
      expect(parseValue(moved.doc).ok).toBe(true);
      expect(applyOps(moved.doc, moved.inverse).doc).toEqual(d0);
      expect(moveMarkerOps(makePin(doc, { element: "r1" }, "side-2", ""), 5, 5)).toEqual([]);
   });
});
