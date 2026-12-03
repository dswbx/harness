import { describe, expect, it } from "vitest";
import { EditError, planEdit } from "../agent/edit";
import { canvasGet } from "../agent/get";
import { fromClipboard, toClipboard } from "../board/clipboard";
import { createFlowMapper } from "../board/flow";
import v1 from "./fixtures/v1.json?raw";
import v1Html from "./fixtures/v1-html.json?raw";
import v1Unknown from "./fixtures/v1-unknown.json?raw";
import { applyOps } from "./ops";
import { parse, serialize } from "./parse";
import { type CanvasDoc, isUnknownElement } from "./schema";
import { UndoHistory } from "./undo";

const load = (text: string): CanvasDoc => {
   const r = parse(text);
   if (!r.ok) throw new Error(r.error);
   return r.doc;
};
const raw = JSON.parse(v1Unknown) as { elements: { id: string }[] };
const original = raw.elements.find((e) => e.id === "f1") as Record<string, unknown>;
const find = (d: CanvasDoc, id: string) => d.elements.find((e) => e.id === id);

describe("elements of an unknown type", () => {
   it("keeps the element with all its fields, in z-order", () => {
      const doc = load(v1Unknown);
      expect(doc.elements.map((e) => e.id)).toEqual(["r1", "f1", "t1"]);
      expect(find(doc, "f1")).toEqual(original);
      expect(isUnknownElement(find(doc, "f1")!)).toBe(true);
      expect(isUnknownElement(find(doc, "r1")!)).toBe(false);
   });

   it("round-trips through serialize with the same content", () => {
      const doc = load(v1Unknown);
      expect(JSON.parse(serialize(doc))).toEqual(JSON.parse(v1Unknown));
      expect(load(serialize(doc))).toEqual(doc);
   });

   it("still rejects an unknown type without the box fields, and known types that fail", () => {
      const els = (e: unknown) => JSON.stringify({ version: 1, elements: [e] });
      expect(parse(els({ id: "x", type: "future-thing", x: 0, y: 0 })).ok).toBe(false);
      expect(parse(els({ type: "future-thing", x: 0, y: 0, w: 1, h: 1 })).ok).toBe(false);
      expect(parse(els({ id: "x", x: 0, y: 0, w: 1, h: 1 })).ok).toBe(false);
      expect(parse(els({ id: "x", type: "rect", x: 0, y: 0, w: 1, h: 1 })).ok).toBe(false);
   });

   it("the older fixtures still parse", () => {
      expect(parse(v1).ok).toBe(true);
      expect(parse(v1Html).ok).toBe(true);
   });

   it("moves, resizes, reorders and deletes; other fields stay", () => {
      const doc = load(v1Unknown);
      const moved = applyOps(doc, [
         { op: "move", ids: ["f1", "r1"], dx: 10, dy: -5 },
         { op: "update", id: "f1", patch: { w: 300, h: 80 } },
         { op: "reorder", ids: ["f1"], to: "front" },
      ]).doc;
      expect(moved.elements.map((e) => e.id)).toEqual(["r1", "t1", "f1"]);
      expect(find(moved, "f1")).toEqual({ ...original, x: 210, y: 35, w: 300, h: 80 });
      // Moving others leaves it as it is.
      const other = applyOps(doc, [{ op: "move", ids: ["r1"], dx: 5, dy: 5 }]).doc;
      expect(find(other, "f1")).toEqual(original);
      const gone = applyOps(doc, [{ op: "delete", ids: ["f1"] }]).doc;
      expect(gone.elements.map((e) => e.id)).toEqual(["r1", "t1"]);
   });

   it("undo brings it back unchanged", () => {
      const doc = load(v1Unknown);
      const h = new UndoHistory();
      const del = applyOps(doc, [{ op: "delete", ids: ["f1"] }]);
      h.record(del.inverse);
      const back = h.undo(del.doc)!.doc;
      expect(back).toEqual(doc);
   });

   it("is drawn as a placeholder node with its box", () => {
      const { nodes } = createFlowMapper()(load(v1Unknown), [], null);
      const node = nodes.find((n) => n.id === "f1")!;
      expect(node.type).toBe("placeholder");
      expect(node).toMatchObject({ position: { x: 200, y: 40 }, width: 240, height: 120 });
   });

   it("is copied whole with a new id", () => {
      const doc = load(v1Unknown);
      const els = fromClipboard(toClipboard(doc, ["f1"])!, 24)!;
      expect(els).toHaveLength(1);
      expect(els[0]).toMatchObject({
         widget: original?.widget,
         caption: "Feeder level",
         x: 224,
         y: 64,
         createdBy: "user",
      });
      expect(els[0]!.id).not.toBe("f1");
   });

   it("canvas_get returns its fields and a note", () => {
      const out = JSON.parse(canvasGet(load(v1Unknown), { ids: ["f1"] }));
      expect(out.elements[0]).toMatchObject({ ...original });
      expect(out.elements[0].unknown).toContain("future-thing");
      expect(
         JSON.parse(canvasGet(load(v1Unknown), { ids: ["r1"] })).elements[0],
      ).not.toHaveProperty("unknown");
   });

   it("canvas_edit may move and delete it, but refuses to update its fields", () => {
      const doc = load(v1Unknown);
      const plan = planEdit(
         doc,
         {
            ops: [
               { op: "move", ids: ["f1"], dx: 1, dy: 2 },
               { op: "delete", ids: ["f1"] },
            ],
         },
         "thread-1",
      );
      expect(applyOps(doc, plan.ops).doc.elements.map((e) => e.id)).toEqual(["r1", "t1"]);
      const update = () =>
         planEdit(doc, { ops: [{ op: "update", id: "f1", set: { x: 5 } }] }, "thread-1");
      expect(update).toThrow(EditError);
      expect(update).toThrow(/unknown to this build/);
   });
});
