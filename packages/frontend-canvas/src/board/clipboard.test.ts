import { describe, expect, it } from "vitest";
import v1 from "../doc/fixtures/v1.json?raw";
import { applyOps } from "../doc/ops";
import { parse } from "../doc/parse";
import { type ArrowElement, type CanvasDoc, NO_TERMINAL } from "../doc/schema";
import { fromClipboard, toClipboard } from "./clipboard";

const fixture = (): CanvasDoc => {
   const r = parse(v1);
   if (!r.ok) throw new Error(r.error);
   return r.doc;
};

describe("clipboard", () => {
   it("round trip: new ids, moved by the offset, arrows bound to the copies", () => {
      const doc = fixture();
      const text = toClipboard(doc, ["a1", "e1", "r1"])!;
      const els = fromClipboard(text, 24)!;
      // z-order of the document, not of the selection.
      expect(els.map((e) => e.type)).toEqual(["rect", "ellipse", "arrow"]);
      const [r, e, a] = els as [CanvasDoc["elements"][0], CanvasDoc["elements"][0], ArrowElement];
      for (const el of els) {
         expect(doc.elements.some((x) => x.id === el.id)).toBe(false);
         expect(el.createdBy).toBe("user");
      }
      expect(r).toMatchObject({ type: "rect", x: 104, y: 104, w: 200, label: "Garden plan" });
      expect(e).toMatchObject({ type: "ellipse", x: 444, y: 84 });
      expect(a.from).toEqual({ element: r.id });
      expect(a.to).toEqual({ element: e.id });
      // The copies apply to the document as they are.
      const next = applyOps(
         doc,
         els.map((element) => ({ op: "create" as const, element })),
      ).doc;
      expect(next.elements).toHaveLength(doc.elements.length + 3);
   });

   it("an end bound to an element not copied becomes loose where its center was", () => {
      const doc = fixture();
      const [a] = fromClipboard(toClipboard(doc, ["a2"])!, 10) as [ArrowElement];
      // e1 is 420,60 180x140: center 510,130, plus the offset.
      expect(a.from).toEqual({ x: 520, y: 140 });
      expect(a.to).toEqual({ x: 730, y: 310 });
   });

   it("does not copy pins (a pin is a side chat's place)", () => {
      const els = fromClipboard(toClipboard(fixture(), ["r1", "p1"])!, 0)!;
      expect(els.map((e) => e.type)).toEqual(["rect"]);
   });

   it("a terminal copy gets no shell (the original keeps its own)", () => {
      const doc: CanvasDoc = {
         version: 1,
         elements: [{ ...fixture().elements[0]!, id: "k1", type: "terminal", terminalId: 3 }],
      };
      const [k] = fromClipboard(toClipboard(doc, ["k1"])!, 24)!;
      expect(k).toMatchObject({ type: "terminal", terminalId: NO_TERMINAL });
   });

   it("each paste gets new ids", () => {
      const text = toClipboard(fixture(), ["r1"])!;
      expect(fromClipboard(text, 24)![0]!.id).not.toBe(fromClipboard(text, 48)![0]!.id);
   });

   it("ignores text that is not board elements", () => {
      expect(toClipboard(fixture(), [])).toBeNull();
      expect(toClipboard(fixture(), ["gone"])).toBeNull();
      expect(fromClipboard("hello", 0)).toBeNull();
      expect(fromClipboard('{"elements": []}', 0)).toBeNull();
      expect(fromClipboard('{"harness-canvas": 1, "elements": [{"type": "rect"}]}', 0)).toBeNull();
   });
});

describe("clipboard groups", () => {
   it("copies are their own Groups: group ids are remapped, shared ones stay shared", () => {
      const rect = (id: string, groups: string[]) => ({
         id,
         type: "rect" as const,
         x: 0,
         y: 0,
         w: 10,
         h: 10,
         style: {},
         createdAt: 1,
         createdBy: "user",
         label: "",
         groups,
      });
      const doc: CanvasDoc = {
         version: 1,
         elements: [rect("a", ["in", "out"]), rect("b", ["in", "out"]), rect("c", ["out"])],
      };
      const els = fromClipboard(toClipboard(doc, ["a", "b", "c"])!, 10)!;
      const gs = els.map((e) => (e as { groups?: string[] }).groups!);
      expect(gs[0]).toEqual(gs[1]);
      expect(gs[2]).toEqual([gs[0]![1]]);
      expect(gs[0]![0]).not.toBe("in");
      expect(gs[0]![1]).not.toBe("out");
      // A second paste gets other ids again.
      const again = fromClipboard(toClipboard(doc, ["a", "b", "c"])!, 10)!;
      expect((again[0] as { groups?: string[] }).groups![1]).not.toBe(gs[0]![1]);
   });
});
