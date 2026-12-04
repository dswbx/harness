import { describe, expect, it } from "vitest";
import v1Groups from "./fixtures/v1-groups.json?raw";
import {
   boundsOf,
   expandSelection,
   groupOps,
   groupsOf,
   membersOf,
   resizeBox,
   scaleOps,
   selectedGroups,
   topGroup,
   ungroupOps,
} from "./groups";
import { makeTaskCard } from "./make";
import { applyOps, OpError } from "./ops";
import { parse } from "./parse";
import { type CanvasDoc, type CanvasElement, TASK_CARD_LIMITS } from "./schema";

const rect = (id: string, x: number, groups?: string[]): CanvasElement => ({
   id,
   type: "rect",
   x,
   y: 0,
   w: 100,
   h: 50,
   style: {},
   createdAt: 1,
   createdBy: "user",
   label: id,
   ...(groups ? { groups } : {}),
});
const doc = (...elements: CanvasElement[]): CanvasDoc => ({ version: 1, elements });
const ids = (d: CanvasDoc) => d.elements.map((e) => e.id);
const groups = (d: CanvasDoc, id: string) => groupsOf(d.elements.find((e) => e.id === id)!);

describe("groupOps / ungroupOps", () => {
   it("adds the new Group last (outermost) and makes members contiguous at the topmost", () => {
      const d = doc(rect("a", 0), rect("x", 200), rect("b", 400), rect("y", 600), rect("c", 800));
      const { ops, id } = groupOps(d, ["a", "b", "c"], "g1");
      expect(id).toBe("g1");
      const r = applyOps(d, ops);
      expect(ids(r.doc)).toEqual(["x", "y", "a", "b", "c"]);
      expect(r.doc.elements.filter((e) => groupsOf(e).includes("g1")).length).toBe(3);
      // One undo step restores the document, order and groups.
      expect(applyOps(r.doc, r.inverse).doc).toEqual(d);
   });

   it("nests: an outer Group goes after the inner one", () => {
      const d1 = applyOps(
         doc(rect("a", 0), rect("b", 200), rect("c", 400)),
         groupOps(doc(rect("a", 0), rect("b", 200), rect("c", 400)), ["a", "b"], "in").ops,
      ).doc;
      const d2 = applyOps(d1, groupOps(d1, ["a", "b", "c"], "out").ops).doc;
      expect(groups(d2, "a")).toEqual(["in", "out"]);
      expect(groups(d2, "c")).toEqual(["out"]);
   });

   it("does not reorder members that are already contiguous", () => {
      const d = doc(rect("x", 0), rect("a", 100), rect("b", 200));
      expect(groupOps(d, ["a", "b"], "g").ops.some((o) => o.op === "reorder")).toBe(false);
   });

   it("rejects fewer than 2 elements, missing ids and pins", () => {
      const d = doc(rect("a", 0), rect("b", 100));
      expect(() => groupOps(d, ["a"])).toThrow(OpError);
      expect(() => groupOps(d, ["a", "zz"])).toThrow(/no element zz/);
      const pin = { ...rect("p", 0), type: "pin" } as unknown as CanvasElement;
      expect(() => groupOps(doc(rect("a", 0), pin), ["a", "p"])).toThrow(/pin/);
   });

   it("ungroup drops only that id and removes an empty groups field", () => {
      const d = doc(
         rect("a", 0, ["in", "out"]),
         rect("b", 100, ["in", "out"]),
         rect("c", 200, ["out"]),
      );
      const out = applyOps(d, ungroupOps(d, "out")).doc;
      expect(groups(out, "a")).toEqual(["in"]);
      expect(out.elements[2]).not.toHaveProperty("groups");
      expect(() => ungroupOps(d, "nope")).toThrow(OpError);
      const back = applyOps(out, applyOps(d, ungroupOps(d, "out")).inverse).doc;
      expect(back).toEqual(d);
   });
});

describe("selection", () => {
   const d = doc(
      rect("a", 0, ["in", "out"]),
      rect("b", 100, ["in", "out"]),
      rect("c", 200, ["out"]),
      rect("l", 300),
   );

   it("a click selects the outermost Group; drilled in, one level down", () => {
      expect(topGroup(d.elements[0]!, null)).toBe("out");
      expect(topGroup(d.elements[0]!, "out")).toBe("in");
      expect(topGroup(d.elements[0]!, "in")).toBeNull();
      expect(topGroup(d.elements[2]!, "out")).toBeNull();
      expect(topGroup(d.elements[3]!, null)).toBeNull();
      expect(expandSelection(d, ["a"], null)).toEqual(["a", "b", "c"]);
      expect(expandSelection(d, ["a"], "out")).toEqual(["a", "b"]);
      expect(expandSelection(d, ["c"], "out")).toEqual(["c"]);
      expect(expandSelection(d, ["a"], "in")).toEqual(["a"]);
      expect(expandSelection(d, ["l", "b"], null)).toEqual(["l", "b", "a", "c"]);
      expect(selectedGroups(d, ["a", "b", "c", "l"], null)).toEqual(["out"]);
      expect(membersOf(d, "in").map((e) => e.id)).toEqual(["a", "b"]);
   });

   it("works with the fixture, unknown types included", () => {
      const r = parse(v1Groups);
      if (!r.ok) throw new Error(r.error);
      expect(expandSelection(r.doc, ["g_x"], null)).toEqual(["g_x", "g_a", "g_b", "g_c"]);
   });
});

describe("resize", () => {
   const b = { x: 0, y: 0, w: 200, h: 100 };

   it("resizeBox keeps the opposite side, a minimum size, and the ratio with Shift", () => {
      expect(resizeBox(b, 1, 1, 100, 50, false)).toEqual({ x: 0, y: 0, w: 300, h: 150 });
      expect(resizeBox(b, -1, -1, 50, 20, false)).toEqual({ x: 50, y: 20, w: 150, h: 80 });
      expect(resizeBox(b, 1, 0, -500, 0, false)).toMatchObject({ w: 8, h: 100 });
      expect(resizeBox(b, 1, 1, 100, 0, true)).toEqual({ x: 0, y: 0, w: 300, h: 150 });
      // An edge with Shift: the other axis follows around the middle.
      expect(resizeBox(b, 1, 0, 200, 0, true)).toEqual({ x: 0, y: -50, w: 400, h: 200 });
   });

   it("scaleOps scales boxes, a text's x, y and w, loose arrow ends, not bound ends", () => {
      const text = {
         ...rect("t", 100),
         type: "text",
         w: 80,
         h: 30,
         text: "t",
         fontSize: 22,
         weight: "normal",
         align: "start",
      } as unknown as CanvasElement;
      const auto = { ...text, id: "t0", w: 0 } as CanvasElement;
      const arrow = {
         ...rect("ar", 0),
         type: "arrow",
         from: { element: "a" },
         to: { x: 200, y: 100 },
         bend: 0,
         heads: "end",
         label: "",
         w: 200,
         h: 100,
      } as unknown as CanvasElement;
      const els = [rect("a", 0), text, auto, arrow];
      const d = doc(...els);
      const to = { x: 10, y: 20, w: 400, h: 200 };
      const out = applyOps(d, scaleOps(els, b, to)).doc.elements as unknown as Record<
         string,
         unknown
      >[];
      expect(out[0]).toMatchObject({ x: 10, y: 20, w: 200, h: 100 });
      expect(out[1]).toMatchObject({ x: 210, y: 20, w: 160, h: 30 });
      expect(out[2]).toMatchObject({ x: 210, w: 0, h: 30 });
      expect(out[3]).toMatchObject({ from: { element: "a" }, to: { x: 410, y: 220 } });
      expect(boundsOf(els)).toMatchObject({ x: 0, y: 0 });
   });

   it("a task card in a group: its drawn box counts, scaling holds it to the card limits", () => {
      const L = TASK_CARD_LIMITS;
      const card = { ...makeTaskCard("t1", 0, 200), id: "c", w: 280, h: 132 };
      const els = [rect("a", 0), card];
      const from = boundsOf(els)!;
      // Drawn 280×64: the group ends at its bottom, not the saved 132.
      expect(from).toEqual({ x: 0, y: 0, w: 280, h: 264 });
      const to = { x: 0, y: 0, w: from.w * 2, h: from.h * 2 };
      const out = applyOps(doc(...els), scaleOps(els, from, to)).doc.elements;
      // Its top left scales as any element's; the size is held to the limits.
      expect(out[1]).toMatchObject({ x: 0, y: 400, w: L.maxW, h: L.maxH });
   });
});
