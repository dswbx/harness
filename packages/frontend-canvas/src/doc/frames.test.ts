import { describe, expect, it } from "vitest";
import { fromClipboard, toClipboard } from "../board/clipboard";
import v1Frames from "./fixtures/v1-frames.json?raw";
import {
   captureOps,
   clipInset,
   foldedMembers,
   frameAt,
   frameMembers,
   frameOf,
   placeCreates,
   refitOps,
   withMembers,
   wrapOps,
} from "./frames";
import { arrowGeo, hitTest } from "./geometry";
import { boundsOf } from "./groups";
import { applyOps } from "./ops";
import { parse, serialize } from "./parse";
import { boxOf, type CanvasDoc, type CanvasElement, collapsedSize } from "./schema";

const load = (): CanvasDoc => {
   const r = parse(v1Frames);
   if (!r.ok) throw new Error(r.error);
   return r.doc;
};

const rect = (id: string, x: number, y: number, frameId?: string): CanvasElement => ({
   id,
   type: "rect",
   x,
   y,
   w: 100,
   h: 60,
   style: {},
   createdAt: 1,
   createdBy: "user",
   label: id,
   ...(frameId ? { frameId } : {}),
});

const frame = (id: string, x: number, y: number, collapsed = false): CanvasElement => ({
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
   ...(collapsed ? { collapsed: true } : {}),
});

const get = (doc: CanvasDoc, id: string) => doc.elements.find((e) => e.id === id)!;
const fid = (doc: CanvasDoc, id: string) => (get(doc, id) as { frameId?: string }).frameId;

describe("frames: the document", () => {
   it("loads frames and frameId (still version 1: the fields are additive)", () => {
      const doc = load();
      expect(doc.version).toBe(1);
      expect(get(doc, "f_shut")).toMatchObject({ type: "frame", name: "Later", collapsed: true });
      expect(parse(serialize(doc))).toEqual({ ok: true, doc });
   });

   it("an id that names no frame reads as no frame", () => {
      const doc = load();
      expect(frameOf(doc, get(doc, "loose"))).toBeNull();
      expect(frameOf(doc, get(doc, "m_a"))?.id).toBe("f_open");
      expect(frameMembers(doc, "f_open").map((e) => e.id)).toEqual(["m_a"]);
   });

   it("a collapsed frame's box is its card; its open size stays", () => {
      const doc = load();
      const f = get(doc, "f_shut");
      expect(boxOf(f)).toEqual({ x: 600, y: 0, ...collapsedSize(f) });
      expect(collapsedSize(f)).toEqual({ w: 240, h: 160 });
      expect(f).toMatchObject({ w: 480, h: 320 });
      expect(boundsOf([f])).toEqual({ x: 600, y: 0, w: 240, h: 160 });
   });
});

describe("frames: membership", () => {
   const doc: CanvasDoc = {
      version: 1,
      elements: [frame("f", 0, 0), rect("in", 50, 50), rect("out", 600, 0), rect("edge", 350, 50)],
   };

   it("an element is in the open frame its center is in", () => {
      expect(frameAt(doc, { x: 10, y: 10 })?.id).toBe("f");
      const moved = applyOps(doc, [{ op: "move", ids: ["out"], dx: -500, dy: 50 }]).doc;
      const ops = refitOps(moved, ["out", "in"]);
      expect(ops).toEqual([
         { op: "update", id: "in", patch: { frameId: "f" } },
         { op: "update", id: "out", patch: { frameId: "f" } },
      ]);
      const back = applyOps(applyOps(moved, ops).doc, [
         { op: "move", ids: ["out"], dx: 900, dy: 0 },
      ]).doc;
      expect(refitOps(back, ["out"])).toEqual([
         { op: "update", id: "out", patch: {}, unset: ["frameId"] },
      ]);
   });

   it("a made or resized frame takes what lies wholly inside it, and lets go of members outside", () => {
      const ops = captureOps(doc, "f");
      // "edge" pokes out of the frame: it does not join.
      expect(ops.map((o) => (o.op === "update" ? o.id : ""))).toEqual(["in"]);
      const inDoc = applyOps(doc, ops).doc;
      const smaller = applyOps(inDoc, [{ op: "update", id: "f", patch: { w: 80, h: 80 } }]).doc;
      expect(captureOps(smaller, "f")).toEqual([
         { op: "update", id: "in", patch: {}, unset: ["frameId"] },
      ]);
   });

   it("new elements join the frame they land in, unless they name one", () => {
      const ops = placeCreates(doc, [
         { op: "create", element: rect("n1", 100, 100) },
         { op: "create", element: rect("n2", 900, 900) },
         { op: "create", element: rect("n3", 100, 100, "other") },
      ]);
      expect(
         ops.map((o) =>
            o.op === "create" ? fid({ version: 1, elements: [o.element] }, o.element.id) : null,
         ),
      ).toEqual(["f", undefined, "other"]);
   });

   it("collapsed frames take no new members, and their members stay put", () => {
      const shut: CanvasDoc = {
         version: 1,
         elements: [frame("f", 0, 0, true), rect("m", 20, 20, "f")],
      };
      expect(frameAt(shut, { x: 10, y: 10 })).toBeNull();
      expect(refitOps(shut, ["m"])).toEqual([]);
      expect(captureOps(shut, "f")).toEqual([]);
   });

   it("wraps elements in a new frame with padding", () => {
      const r = wrapOps(doc, ["in", "out", "f"], "Wrapped")!;
      expect(r.frame).toMatchObject({ x: 18, y: -32, w: 714, h: 174, name: "Wrapped" });
      const after = applyOps(doc, r.ops).doc;
      expect(fid(after, "in")).toBe(r.frame.id);
      expect(fid(after, "out")).toBe(r.frame.id);
      expect(fid(after, "f")).toBeUndefined();
      expect(wrapOps(doc, ["f"])).toBeNull();
   });
});

describe("frames: ops", () => {
   const doc: CanvasDoc = {
      version: 1,
      elements: [frame("f", 0, 0), rect("m", 50, 50, "f"), rect("x", 600, 0)],
   };

   it("moving a frame moves its members; undo moves them back", () => {
      const r = applyOps(doc, [{ op: "move", ids: ["f"], dx: 10, dy: 20 }]);
      expect(get(r.doc, "m")).toMatchObject({ x: 60, y: 70 });
      expect(get(r.doc, "x")).toMatchObject({ x: 600, y: 0 });
      expect(applyOps(r.doc, r.inverse).doc).toEqual(doc);
   });

   it("a member moved with its frame is moved once", () => {
      const r = applyOps(doc, [{ op: "move", ids: ["f", "m"], dx: 10, dy: 0 }]);
      expect(get(r.doc, "m")).toMatchObject({ x: 60 });
   });

   it("deleting a frame keeps its members, in no frame; undo restores both", () => {
      const r = applyOps(doc, [{ op: "delete", ids: ["f"] }]);
      expect(get(r.doc, "m")).not.toHaveProperty("frameId");
      expect(applyOps(r.doc, r.inverse).doc).toEqual(doc);
   });

   it("withMembers adds the members of selected frames", () => {
      expect(withMembers(doc, ["f"])).toEqual(["f", "m"]);
      expect(withMembers(doc, ["x"])).toEqual(["x"]);
   });
});

describe("frames: collapsed", () => {
   const doc: CanvasDoc = {
      version: 1,
      elements: [
         frame("f", 0, 0, true),
         rect("m", 200, 200, "f"),
         rect("x", 600, 0),
         {
            id: "a",
            type: "arrow",
            x: 0,
            y: 0,
            w: 0,
            h: 0,
            style: {},
            createdAt: 1,
            createdBy: "user",
            from: { element: "x" },
            to: { element: "m" },
            bend: 0,
            heads: "end",
            label: "",
         },
      ],
   };

   it("hides the members of collapsed frames, except the open one", () => {
      expect([...foldedMembers(doc)]).toEqual([["m", "f"]]);
      expect(foldedMembers(doc, "f").size).toBe(0);
   });

   it("arrows to hidden members end at the card; hit tests skip them", () => {
      const arrow = get(doc, "a") as Extract<CanvasElement, { type: "arrow" }>;
      const real = arrowGeo(doc, arrow, 2);
      const folded = arrowGeo(doc, arrow, 2, undefined, { open: null });
      const open = arrowGeo(doc, arrow, 2, undefined, { open: "f" });
      expect(real.b).toEqual(open.b);
      // The card is 240 wide at x 0: the end is at its right side.
      expect(folded.b.x).toBeCloseTo(246, 0);
      expect(hitTest(doc, { x: 250, y: 230 })).toBe("m");
      expect(hitTest(doc, { x: 250, y: 230 }, undefined, undefined, { open: null })).toBeNull();
   });
});

describe("frames: copy and paste", () => {
   it("copies of members are in the copied frame; others are in none", () => {
      const doc: CanvasDoc = {
         version: 1,
         elements: [frame("f", 0, 0), rect("m", 50, 50, "f"), rect("n", 60, 60, "f")],
      };
      const both = fromClipboard(toClipboard(doc, ["f", "m"])!, 24)!;
      const [f2, m2] = both;
      expect(m2).toMatchObject({ frameId: f2!.id });
      expect(f2!.id).not.toBe("f");
      const alone = fromClipboard(toClipboard(doc, ["n"])!, 24)!;
      expect(alone[0]).not.toHaveProperty("frameId");
   });
});

describe("clipInset", () => {
   it("clips the parts outside the frame", () => {
      const f = { x: 0, y: 0, w: 100, h: 100 };
      expect(clipInset(f, { x: 10, y: 10, w: 20, h: 20 })).toBeNull();
      expect(clipInset(f, { x: 90, y: -5, w: 20, h: 20 })).toBe("inset(5px 10px 0px 0px)");
   });
});

describe("frames: review fixes", () => {
   const arrow = (id: string, from: string, to: string, frameId?: string): CanvasElement => ({
      id,
      type: "arrow",
      x: 0,
      y: 0,
      w: 0,
      h: 0,
      style: {},
      createdAt: 1,
      createdBy: "user",
      from: { element: from },
      to: { element: to },
      bend: 0,
      heads: "end",
      label: "",
      ...(frameId ? { frameId } : {}),
   });

   it("an arrow member bound to an element outside is not hidden: it ends at the card", () => {
      const doc: CanvasDoc = {
         version: 1,
         elements: [
            frame("f", 0, 0, true),
            rect("m", 20, 20, "f"),
            rect("n", 200, 20, "f"),
            rect("x", 900, 0),
            arrow("out", "m", "x", "f"),
            arrow("in", "m", "n", "f"),
         ],
      };
      const folded = foldedMembers(doc);
      expect(folded.has("out")).toBe(false);
      expect(folded.has("in")).toBe(true);
   });

   it("hit tests pick an element over the frame behind it, even when the frame is later", () => {
      const doc: CanvasDoc = { version: 1, elements: [rect("r", 50, 50), frame("f", 0, 0)] };
      expect(hitTest(doc, { x: 60, y: 60 })).toBe("r");
      expect(hitTest(doc, { x: 300, y: 250 })).toBe("f");
   });

   it("in the overlay, hit tests see only the open frame's members", () => {
      const doc: CanvasDoc = {
         version: 1,
         elements: [frame("f", 0, 0, true), rect("m", 200, 200, "f"), rect("x", 10, 10)],
      };
      const open = { open: "f" };
      expect(hitTest(doc, { x: 20, y: 20 }, undefined, undefined, open)).toBeNull();
      expect(hitTest(doc, { x: 210, y: 210 }, undefined, undefined, open)).toBe("m");
   });
});
