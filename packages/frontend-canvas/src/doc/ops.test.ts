import { describe, expect, it } from "vitest";
import v1 from "./fixtures/v1.json?raw";
import { applyOps, type Op, OpError } from "./ops";
import { parse } from "./parse";
import type { CanvasDoc, CanvasElement } from "./schema";

const fixture = (): CanvasDoc => {
   const r = parse(v1);
   if (!r.ok) throw new Error(r.error);
   return r.doc;
};
const byId = (doc: CanvasDoc, id: string) => doc.elements.find((e) => e.id === id);
const ids = (doc: CanvasDoc) => doc.elements.map((e) => e.id);

const newText: CanvasElement = {
   id: "t2",
   type: "text",
   x: 10,
   y: 20,
   w: 100,
   h: 30,
   style: {},
   createdAt: 1764000100000,
   createdBy: "thread-main",
   text: "Buy seeds",
   fontSize: 16,
   weight: "bold",
   align: "middle",
};

const cases: [string, Op[]][] = [
   ["create on top", [{ op: "create", element: newText }]],
   ["create at an index", [{ op: "create", element: newText, index: 1 }]],
   ["update", [{ op: "update", id: "r1", patch: { label: "Herb garden", w: 260 } }]],
   ["update a new field", [{ op: "update", id: "r1", patch: { measured: { w: 1, h: 2 } } }]],
   ["unset a field", [{ op: "update", id: "t1", patch: {}, unset: ["measured"] }]],
   ["move", [{ op: "move", ids: ["r1", "a2", "p2", "p3"], dx: 15, dy: -5 }]],
   ["connect", [{ op: "connect", id: "a2", end: "to", target: { element: "n1" } }]],
   ["disconnect", [{ op: "connect", id: "a1", end: "from", target: { x: 1, y: 2 } }]],
   ["set a note's frame", [{ op: "update", id: "n1", patch: { frame: "none" } }]],
   [
      "create an html element",
      [
         {
            op: "create",
            element: {
               ...newText,
               id: "h2",
               type: "html",
               path: "canvas/html-moth.html",
               frame: "none",
               fit: "height",
            } as unknown as CanvasElement,
         },
      ],
   ],
   ["delete", [{ op: "delete", ids: ["e1", "t1"] }]],
   ["delete an element and its arrow", [{ op: "delete", ids: ["r1", "a1"] }]],
   ["reorder to front", [{ op: "reorder", ids: ["r1", "t1"], to: "front" }]],
   ["reorder to back", [{ op: "reorder", ids: ["f1", "a2"], to: "back" }]],
   ["reorder to an index", [{ op: "reorder", ids: ["r1", "x1"], to: 4 }]],
   [
      "a group",
      [
         { op: "create", element: newText },
         { op: "move", ids: ["t2", "r1"], dx: 5, dy: 5 },
         { op: "connect", id: "a2", end: "to", target: { element: "t2" } },
         { op: "reorder", ids: ["t2"], to: "back" },
         { op: "delete", ids: ["e1"] },
      ],
   ],
];

describe("ops", () => {
   it.each(cases)("%s: the inverse restores the document, its inverse redoes it", (_, ops) => {
      const before = fixture();
      const done = applyOps(before, ops);
      expect(done.doc).not.toEqual(before);
      const undone = applyOps(done.doc, done.inverse);
      expect(undone.doc).toEqual(before);
      expect(applyOps(undone.doc, undone.inverse).doc).toEqual(done.doc);
      expect(before).toEqual(fixture());
   });

   it("refuses a frame that is not card or none", () => {
      expect(() =>
         applyOps(fixture(), [{ op: "update", id: "n1", patch: { frame: "glass" } }]),
      ).toThrow(OpError);
   });

   it("delete leaves bound arrow ends and pins at the element's center", () => {
      const { doc } = applyOps(fixture(), [{ op: "delete", ids: ["r1"] }]);
      // r1: x 80, y 80, w 200, h 120.
      expect(byId(doc, "a1")).toMatchObject({ from: { x: 180, y: 140 }, to: { element: "e1" } });
      expect(byId(doc, "p1")).toMatchObject({ anchor: { x: 180, y: 140 } });
   });

   it("delete uses the measured size for the center", () => {
      const bound = applyOps(fixture(), [
         { op: "connect", id: "a2", end: "to", target: { element: "t1" } },
         { op: "delete", ids: ["t1"] },
      ]).doc;
      // t1: x 80, y 260, measured 260 x 58.
      expect(byId(bound, "a2")).toMatchObject({ to: { x: 210, y: 289 } });
   });

   it("move shifts loose arrow ends and pin anchors, not bound ones", () => {
      const { doc } = applyOps(fixture(), [
         { op: "move", ids: ["a2", "p1", "p3"], dx: 10, dy: 20 },
      ]);
      expect(byId(doc, "a2")).toMatchObject({ from: { element: "e1" }, to: { x: 730, y: 320 } });
      expect(byId(doc, "p1")).toMatchObject({ x: 310, y: 80, anchor: { element: "r1" } });
      expect(byId(doc, "p3")).toMatchObject({
         anchor: { area: { x: 70, y: 720, w: 400, h: 200 } },
      });
   });

   it("reorder keeps the picked elements' order", () => {
      const doc = fixture();
      expect(
         ids(applyOps(doc, [{ op: "reorder", ids: ["x1", "r1"], to: "front" }]).doc).slice(-2),
      ).toEqual(["r1", "x1"]);
      expect(
         ids(applyOps(doc, [{ op: "reorder", ids: ["x1", "r1"], to: 1 }]).doc).slice(0, 4),
      ).toEqual(["e1", "r1", "x1", "t1"]);
   });

   it.each<[string, Op]>([
      ["a missing id", { op: "update", id: "nope", patch: { label: "x" } }],
      ["a duplicate id", { op: "create", element: { ...newText, id: "r1" } }],
      ["a changed type", { op: "update", id: "r1", patch: { type: "ellipse" } }],
      ["an invalid result", { op: "update", id: "r1", patch: { label: 3 } }],
      ["an invalid element", { op: "create", element: { ...newText, fontSize: 0 } }],
      ["connecting a non-arrow", { op: "connect", id: "r1", end: "to", target: { x: 0, y: 0 } }],
      [
         "connecting to a missing element",
         { op: "connect", id: "a1", end: "to", target: { element: "nope" } },
      ],
      ["an arrow to itself", { op: "connect", id: "a1", end: "to", target: { element: "a1" } }],
      ["deleting a missing id", { op: "delete", ids: ["r1", "nope"] }],
      ["reordering a missing id", { op: "reorder", ids: ["nope"], to: "front" }],
   ])("refuses %s, all or nothing", (_, op) => {
      const doc = fixture();
      expect(() => applyOps(doc, [{ op: "move", ids: ["r1"], dx: 1, dy: 1 }, op])).toThrow(OpError);
      expect(doc).toEqual(fixture());
   });

   it("lenient skips ops that cannot apply", () => {
      const r = applyOps(
         fixture(),
         [
            { op: "update", id: "nope", patch: { label: "x" } },
            { op: "update", id: "r1", patch: { label: "kept" } },
         ],
         { lenient: true },
      );
      expect(byId(r.doc, "r1")).toMatchObject({ label: "kept" });
      expect(r.inverse).toEqual([{ op: "update", id: "r1", patch: { label: "Garden plan" } }]);
   });
});
