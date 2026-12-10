import { describe, expect, it } from "vitest";
import { fromClipboard, toClipboard } from "../board/clipboard";
import v1Frames from "./fixtures/v1-frames.json?raw";
import v1Nested from "./fixtures/v1-nested-frames.json?raw";
import {
   ancestors,
   canCollapse,
   captureOps,
   clipBox,
   clipInset,
   collapseOps,
   descendantEls,
   descendants,
   expandOps,
   foldedInto,
   foldedMembers,
   frameAt,
   frameByPlace,
   frameIdOf,
   frameMembers,
   frameOf,
   frameTree,
   isContent,
   isInside,
   mapBox,
   placeCreates,
   refitOps,
   SUBCANVAS_PAD,
   subcanvasBounds,
   subcanvasDoc,
   withMembers,
   wrapOps,
} from "./frames";
import { arrowGeo, hitTest } from "./geometry";
import { boundsOf } from "./groups";
import { applyOps, OpError } from "./ops";
import { parse, serialize } from "./parse";
import {
   type ArrowEnd,
   boxOf,
   type CanvasDoc,
   type CanvasElement,
   collapsedSize,
   type FrameElement,
} from "./schema";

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
      const r = wrapOps(doc, ["in", "out"], "Wrapped")!;
      expect(r.frame).toMatchObject({ x: 18, y: -32, w: 714, h: 174, name: "Wrapped" });
      const after = applyOps(doc, r.ops).doc;
      expect(fid(after, "in")).toBe(r.frame.id);
      expect(fid(after, "out")).toBe(r.frame.id);
      expect(fid(after, "f")).toBeUndefined();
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

describe("frames: subcanvas bounds and expand", () => {
   const line = (id: string, from: ArrowEnd, to: ArrowEnd): CanvasElement => ({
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
      frameId: "f",
   });
   // Subcanvas `f` at (0, 0): two members, an arrow from a point to `m2`, and an arrow from `m1`
   // to `x` on the board (not folded: it is drawn to the card).
   const doc: CanvasDoc = {
      version: 1,
      elements: [
         frame("f", 0, 0, true),
         rect("m1", 200, 200, "f"),
         rect("m2", 400, 300, "f"),
         rect("x", 2000, 2000),
         line("a", { x: 150, y: 100 }, { element: "m2" }),
         line("out", { element: "m1" }, { element: "x" }),
      ],
   };

   it("the box of the folded members, arrows from their lines; empty or open frames have none", () => {
      expect(subcanvasBounds(doc, "f")).toEqual({ x: 150, y: 100, w: 350, h: 260 });
      const empty: CanvasDoc = { version: 1, elements: [frame("e", 0, 0, true)] };
      expect(subcanvasBounds(empty, "e")).toBeNull();
      const open: CanvasDoc = { version: 1, elements: [frame("o", 0, 0), rect("m", 10, 10, "o")] };
      expect(subcanvasBounds(open, "o")).toBeNull();
   });

   it("the card's map shows the members with room, or the frame's box when there are none", () => {
      const f = get(doc, "f") as FrameElement;
      expect(mapBox(doc, f)).toEqual({ x: 126, y: 76, w: 398, h: 308 });
      const e = frame("e", 50, 60, true) as FrameElement;
      expect(mapBox({ version: 1, elements: [e] }, e)).toEqual({ x: 50, y: 60, w: 400, h: 300 });
   });

   it("moves the members to the pad inside the frame's corner; the frame keeps its place", () => {
      const out = applyOps(doc, expandOps(doc, "f")).doc;
      const pad = SUBCANVAS_PAD;
      expect(get(out, "f")).toMatchObject({ x: 0, y: 0, w: 350 + pad * 2, h: 260 + pad * 2 });
      expect(get(out, "f")).not.toHaveProperty("collapsed");
      expect(get(out, "a")).toMatchObject({ from: { x: pad, y: pad }, to: { element: "m2" } });
      expect(get(out, "m1")).toMatchObject({ x: 90, y: 140, frameId: "f" });
      expect(get(out, "m2")).toMatchObject({ x: 290, y: 240, frameId: "f" });
      // Not a member: it stays, and nothing on the board joins the frame.
      expect(get(out, "x")).toMatchObject({ x: 2000, y: 2000 });
      expect(fid(out, "x")).toBeUndefined();
      // All members inside the new box, `SUBCANVAS_PAD` from its edges.
      const box = boundsOf(["m1", "m2"].map((id) => get(out, id)))!;
      expect(box.x + box.w).toBe(350 + pad);
      expect(box.y + box.h).toBe(260 + pad);
   });

   it("is one change: its inverse gives back the subcanvas", () => {
      const r = applyOps(doc, expandOps(doc, "f"));
      expect(applyOps(r.doc, r.inverse).doc).toEqual(doc);
   });

   it("an empty subcanvas only opens; a frame that is no subcanvas gives no ops", () => {
      const empty: CanvasDoc = { version: 1, elements: [frame("e", 0, 0, true)] };
      expect(expandOps(empty, "e")).toEqual([
         { op: "update", id: "e", patch: {}, unset: ["collapsed"] },
      ]);
      expect(expandOps({ version: 1, elements: [frame("o", 0, 0)] }, "o")).toEqual([]);
      expect(expandOps(doc, "missing")).toEqual([]);
   });

   it("works on the collapsed frame of a v1 document", () => {
      const v1 = load();
      expect(subcanvasBounds(v1, "f_shut")).toEqual({ x: 640, y: 40, w: 0, h: 30 });
      const out = applyOps(v1, expandOps(v1, "f_shut")).doc;
      expect(get(out, "f_shut")).toMatchObject({ x: 600, y: 0, w: 80, h: 110 });
      expect(get(out, "f_shut")).not.toHaveProperty("collapsed");
      expect(get(out, "m_b")).toMatchObject({ x: 640, y: 40, frameId: "f_shut" });
   });
});

describe("frames: side chat pins in a subcanvas", () => {
   const pin = (id: string, anchor: object, frameId?: string): CanvasElement =>
      ({
         id,
         type: "pin",
         x: 0,
         y: 0,
         w: 24,
         h: 24,
         style: {},
         createdAt: 1,
         createdBy: "user",
         threadId: `t-${id}`,
         title: id,
         anchor,
         ...(frameId ? { frameId } : {}),
      }) as CanvasElement;

   it("turning a frame into a subcanvas takes the pins on points and areas inside it", () => {
      const doc: CanvasDoc = {
         version: 1,
         elements: [
            frame("f", 0, 0),
            rect("m", 20, 20, "f"),
            pin("in", { x: 100, y: 100 }),
            pin("area", { area: { x: 300, y: 200, w: 80, h: 80 } }),
            pin("out", { x: 900, y: 100 }),
            pin("el", { element: "m" }),
         ],
      };
      const next = applyOps(doc, collapseOps(doc, "f")).doc;
      expect((get(next, "f") as FrameElement).collapsed).toBe(true);
      expect(fid(next, "in")).toBe("f");
      expect(fid(next, "area")).toBe("f");
      expect(fid(next, "out")).toBeUndefined();
      expect(fid(next, "el")).toBeUndefined();
      expect(collapseOps(next, "f")).toEqual([]);
   });

   it("moving the card and turning back into a frame carry those pins with the members", () => {
      const doc: CanvasDoc = {
         version: 1,
         elements: [
            frame("f", 0, 0, true),
            rect("m", 1000, 1000, "f"),
            pin("p", { x: 1050, y: 990 }, "f"),
         ],
      };
      const movedDoc = applyOps(doc, [{ op: "move", ids: ["f"], dx: 10, dy: 20 }]).doc;
      expect((get(movedDoc, "p") as { anchor: object }).anchor).toEqual({ x: 1060, y: 1010 });
      const { doc: open, inverse } = applyOps(doc, expandOps(doc, "f"));
      // The box around the members and the pin (10 px above them) starts at the pad.
      const m = get(open, "m");
      expect([m.x, m.y]).toEqual([SUBCANVAS_PAD, SUBCANVAS_PAD + 10]);
      expect((get(open, "p") as { anchor: object }).anchor).toEqual({
         x: 50 + SUBCANVAS_PAD,
         y: SUBCANVAS_PAD,
      });
      // The pin leaves the frame (pins are in no plain frame); undo gives it back.
      expect(fid(open, "p")).toBeUndefined();
      expect(fid(applyOps(open, inverse).doc, "p")).toBe("f");
   });

   it("turning back into a frame keeps a pin far from the members inside the frame", () => {
      const doc: CanvasDoc = {
         version: 1,
         elements: [
            frame("f", 0, 0, true),
            rect("m", 300, 200, "f"),
            pin("p", { x: 20, y: 20 }, "f"),
            pin("a", { area: { x: 500, y: 400, w: 50, h: 50 } }, "f"),
         ],
      };
      const open = applyOps(doc, expandOps(doc, "f")).doc;
      const f = get(open, "f");
      const inFrame = (x: number, y: number) =>
         x >= f.x && y >= f.y && x <= f.x + f.w && y <= f.y + f.h;
      const p = (get(open, "p") as { anchor: { x: number; y: number } }).anchor;
      const a = (
         get(open, "a") as { anchor: { area: { x: number; y: number; w: number; h: number } } }
      ).anchor.area;
      expect(inFrame(p.x, p.y)).toBe(true);
      expect(inFrame(a.x + a.w, a.y + a.h)).toBe(true);
      expect(fid(open, "p")).toBeUndefined();
      // Collapsed again, both join by their place.
      const again = applyOps(open, collapseOps(open, "f")).doc;
      expect([fid(again, "p"), fid(again, "a")]).toEqual(["f", "f"]);
   });
});

describe("frames: nested (ADR 0044)", () => {
   const box = (
      id: string,
      x: number,
      y: number,
      w: number,
      h: number,
      frameId?: string,
      collapsed = false,
   ): CanvasElement => ({
      ...frame(id, x, y, collapsed),
      w,
      h,
      ...(frameId ? { frameId } : {}),
   });
   // App (0, 0) holds Auth (100, 100), which holds b1; App also holds a1.
   const doc: CanvasDoc = {
      version: 1,
      elements: [
         box("app", 0, 0, 1000, 800),
         box("auth", 100, 100, 400, 300, "app"),
         rect("b1", 150, 150, "auth"),
         rect("a1", 700, 100, "app"),
         rect("x", 2000, 2000),
      ],
   };

   it("reads the tree: parents, children, depth, ancestors, descendants", () => {
      const t = frameTree(doc);
      expect(t.parent.get("auth")).toBe("app");
      expect(t.parent.has("app")).toBe(false);
      expect(t.children.get("app")).toEqual(["auth", "a1"]);
      expect([t.depth.get("app"), t.depth.get("auth"), t.depth.get("b1")]).toEqual([0, 1, 2]);
      expect(frameTree(doc)).toBe(t);
      expect(ancestors(doc, "b1")).toEqual(["auth", "app"]);
      expect(descendants(doc, "app")).toEqual(["auth", "b1", "a1"]);
      expect(isInside(doc, "b1", "app")).toBe(true);
      expect(isInside(doc, "x", "app")).toBe(false);
      expect(frameMembers(doc, "app").map((e) => e.id)).toEqual(["auth", "a1"]);
      expect(isContent(get(doc, "auth"))).toBe(false);
      expect(isContent(get(doc, "b1"))).toBe(true);
   });

   it("a frameId in a cycle or naming no frame reads as none", () => {
      const cyc: CanvasDoc = {
         version: 1,
         elements: [
            box("a", 0, 0, 100, 100, "b"),
            box("b", 0, 0, 100, 100, "a"),
            box("c", 0, 0, 50, 50, "a"),
            box("self", 0, 0, 50, 50, "self"),
            rect("m", 0, 0, "a"),
            rect("d", 0, 0, "gone"),
         ],
      };
      expect(frameOf(cyc, get(cyc, "a"))).toBeNull();
      expect(frameOf(cyc, get(cyc, "b"))).toBeNull();
      expect(frameOf(cyc, get(cyc, "self"))).toBeNull();
      expect(frameOf(cyc, get(cyc, "c"))?.id).toBe("a");
      expect(frameOf(cyc, get(cyc, "m"))?.id).toBe("a");
      expect(frameOf(cyc, get(cyc, "d"))).toBeNull();
      expect(descendants(cyc, "a")).toEqual(["c", "m"]);
   });

   it("frameAt picks the deepest open frame, never `except` or a frame in it", () => {
      expect(frameAt(doc, { x: 200, y: 200 })?.id).toBe("auth");
      expect(frameAt(doc, { x: 800, y: 600 })?.id).toBe("app");
      expect(frameAt(doc, { x: 200, y: 200 }, "app")).toBeNull();
      // A new frame drawn in Auth joins Auth.
      const [op] = placeCreates(doc, [{ op: "create", element: box("n", 120, 120, 50, 50) }]);
      expect(op).toMatchObject({ element: { frameId: "auth" } });
      // A frame drawn around Auth (its center in Auth) joins App, not Auth.
      const [around] = placeCreates(doc, [{ op: "create", element: box("m", 50, 50, 600, 500) }]);
      expect(around).toMatchObject({ element: { frameId: "app" } });
   });

   it("a made frame takes elements and frames of its parent; members that leave go to the parent", () => {
      const d: CanvasDoc = {
         version: 1,
         elements: [...doc.elements, box("new", 50, 50, 600, 500, "app")],
      };
      const ops = captureOps(d, "new");
      expect(ops).toEqual([{ op: "update", id: "auth", patch: { frameId: "new" } }]);
      const after = applyOps(d, ops).doc;
      expect(ancestors(after, "b1")).toEqual(["auth", "new", "app"]);
      const small = applyOps(after, [{ op: "update", id: "new", patch: { w: 60, h: 60 } }]).doc;
      expect(captureOps(small, "new")).toEqual([
         { op: "update", id: "auth", patch: { frameId: "app" } },
      ]);
   });

   it("refit moves a frame to the frame its center is in, never into itself", () => {
      const d = applyOps(doc, [{ op: "move", ids: ["auth"], dx: 1500, dy: 1500 }]).doc;
      expect(refitOps(d, ["auth"])).toEqual([
         { op: "update", id: "auth", patch: {}, unset: ["frameId"] },
      ]);
      expect(refitOps(doc, ["auth", "app"])).toEqual([]);
   });

   it("moving the outer frame moves inner frames and their members; undo moves them back", () => {
      const r = applyOps(doc, [{ op: "move", ids: ["app"], dx: 10, dy: 20 }]);
      expect(get(r.doc, "auth")).toMatchObject({ x: 110, y: 120 });
      expect(get(r.doc, "b1")).toMatchObject({ x: 160, y: 170 });
      expect(get(r.doc, "x")).toMatchObject({ x: 2000, y: 2000 });
      expect(applyOps(r.doc, r.inverse).doc).toEqual(doc);
   });

   it("delete op puts the members in the nearest frame above that stays; undo restores", () => {
      const r = applyOps(doc, [{ op: "delete", ids: ["auth"] }]);
      expect(fid(r.doc, "b1")).toBe("app");
      expect(applyOps(r.doc, r.inverse).doc).toEqual(doc);
      const both = applyOps(doc, [{ op: "delete", ids: ["auth", "app"] }]);
      expect(fid(both.doc, "b1")).toBeUndefined();
      expect(fid(both.doc, "a1")).toBeUndefined();
      expect(applyOps(both.doc, both.inverse).doc).toEqual(doc);
   });

   it("withMembers takes all descendants (Delete and copy of the outer frame)", () => {
      expect(withMembers(doc, ["app"])).toEqual(["app", "auth", "b1", "a1"]);
      const gone = applyOps(doc, [{ op: "delete", ids: withMembers(doc, ["app"]) }]).doc;
      expect(gone.elements.map((e) => e.id)).toEqual(["x"]);
   });

   it("a copy of the outer frame keeps the inner chain", () => {
      const copy = fromClipboard(toClipboard(doc, withMembers(doc, ["app"]))!, 24)!;
      const [app2, auth2, b2, a2] = copy;
      expect(app2).not.toHaveProperty("frameId");
      expect(auth2).toMatchObject({ type: "frame", frameId: app2!.id });
      expect(b2).toMatchObject({ frameId: auth2!.id });
      expect(a2).toMatchObject({ frameId: app2!.id });
   });

   it("refuses to put a frame in itself or a frame in it", () => {
      expect(() =>
         applyOps(doc, [{ op: "update", id: "app", patch: { frameId: "auth" } }]),
      ).toThrow(OpError);
      expect(() => applyOps(doc, [{ op: "update", id: "app", patch: { frameId: "app" } }])).toThrow(
         OpError,
      );
      const ok = applyOps(doc, [{ op: "update", id: "auth", patch: {}, unset: ["frameId"] }]);
      expect(frameOf(ok.doc, get(ok.doc, "auth"))).toBeNull();
   });

   it("wraps frames; the new frame takes the parent the wrapped share", () => {
      const r = wrapOps(doc, ["auth", "a1", "b1"])!;
      expect(r.frame.frameId).toBe("app");
      const after = applyOps(doc, r.ops).doc;
      expect(ancestors(after, "b1")).toEqual(["auth", r.frame.id, "app"]);
      expect(ancestors(after, "a1")).toEqual([r.frame.id, "app"]);
      const mixed = wrapOps(doc, ["b1", "x"])!;
      expect(mixed.frame).not.toHaveProperty("frameId");
   });

   it("only a frame with no subcanvas above or below can turn into one", () => {
      expect(canCollapse(doc, "app")).toBe(true);
      expect(canCollapse(doc, "auth")).toBe(true);
      expect(canCollapse(doc, "b1")).toBe(false);
      const shutInner = applyOps(doc, collapseOps(doc, "auth")).doc;
      expect(canCollapse(shutInner, "app")).toBe(false);
      expect(collapseOps(shutInner, "app")).toEqual([]);
      const shutOuter = applyOps(doc, collapseOps(doc, "app")).doc;
      expect(canCollapse(shutOuter, "auth")).toBe(false);
      expect(collapseOps(shutOuter, "auth")).toEqual([]);
   });

   it("a subcanvas folds inner frames and their members; its document holds them", () => {
      const shut = applyOps(doc, collapseOps(doc, "app")).doc;
      expect([...foldedMembers(shut)]).toEqual([
         ["auth", "app"],
         ["b1", "app"],
         ["a1", "app"],
      ]);
      expect(foldedMembers(shut, "app").size).toBe(0);
      expect(foldedInto(shut, get(shut, "b1"))?.id).toBe("app");
      expect(foldedInto(shut, get(shut, "b1"), "app")).toBeNull();
      expect(subcanvasBounds(shut, "app")).toEqual({ x: 100, y: 100, w: 700, h: 300 });
      const inner = subcanvasDoc(shut, "app");
      expect(inner.elements.map((e) => e.id)).toEqual(["auth", "b1", "a1"]);
      expect(frameOf(inner, get(inner, "b1"))?.id).toBe("auth");
      // Folded frames are not on the board: nothing joins them by place.
      expect(frameAt(shut, { x: 200, y: 200 })).toBeNull();
      expect(refitOps(shut, ["b1"])).toEqual([]);
   });

   it("an arrow folds when both bound ends are under the subcanvas", () => {
      const line = (id: string, from: string, to: string): CanvasElement => ({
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
         frameId: "auth",
      });
      const shut: CanvasDoc = {
         version: 1,
         elements: [...doc.elements, line("in", "b1", "a1"), line("out", "b1", "x")].map((e) =>
            e.id === "app" ? { ...e, collapsed: true } : e,
         ),
      };
      const folded = foldedMembers(shut);
      expect(folded.get("in")).toBe("app");
      expect(folded.has("out")).toBe(false);
   });

   it("turning back into a frame moves inner frames with their members", () => {
      const shut = applyOps(doc, collapseOps(doc, "app")).doc;
      const r = applyOps(shut, expandOps(shut, "app"));
      const pad = SUBCANVAS_PAD;
      expect(get(r.doc, "auth")).toMatchObject({ x: pad, y: pad, frameId: "app" });
      expect(get(r.doc, "b1")).toMatchObject({ x: pad + 50, y: pad + 50, frameId: "auth" });
      expect(get(r.doc, "a1")).toMatchObject({ x: pad + 600, y: pad });
      expect(get(r.doc, "app")).toMatchObject({ w: 700 + pad * 2, h: 300 + pad * 2 });
      expect(applyOps(r.doc, r.inverse).doc).toEqual(shut);
   });

   it("loads the v1 nested fixture", () => {
      const r = parse(v1Nested);
      if (!r.ok) throw new Error(r.error);
      const d = r.doc;
      expect(d.version).toBe(1);
      expect(ancestors(d, "n_seed")).toEqual(["f_inner", "f_outer"]);
      expect(frameOf(d, get(d, "f_loop_a"))).toBeNull();
      expect(frameOf(d, get(d, "f_loop_b"))).toBeNull();
      expect(parse(serialize(d))).toEqual({ ok: true, doc: d });
   });
});

describe("frames: placement in an open subcanvas (ADR 0044)", () => {
   const sized = (id: string, x: number, y: number, w: number, h: number, frameId?: string) => ({
      ...frame(id, x, y),
      w,
      h,
      ...(frameId ? { frameId } : {}),
   });
   // Subcanvas "sub" (collapsed) holds "inner" (0..400), which holds "m". "board" is a board frame
   // at the same place (members keep board coordinates).
   const doc: CanvasDoc = {
      version: 1,
      elements: [
         { ...frame("sub", 0, 0, true) },
         sized("inner", 0, 0, 400, 300, "sub"),
         rect("m", 50, 50, "inner"),
         rect("loose", 600, 600, "sub"),
         sized("board", 0, 0, 1000, 1000),
      ],
   };
   const at = (x: number, y: number) => ({ ...rect("new", x, y), w: 10, h: 10 });

   it("frameAt with open sees only the frames in it; frameByPlace falls back to it", () => {
      expect(frameAt(doc, { x: 100, y: 100 })?.id).toBe("board");
      expect(frameAt(doc, { x: 100, y: 100 }, undefined, "sub")?.id).toBe("inner");
      expect(frameByPlace(doc, at(100, 100), "sub")).toBe("inner");
      expect(frameByPlace(doc, at(700, 700), "sub")).toBe("sub");
      expect(frameByPlace(doc, at(700, 700))).toBe("board");
   });

   it("placeCreates with open: new elements and frames go in it, a frame outside it is replaced", () => {
      const ops = placeCreates(
         doc,
         [
            { op: "create", element: at(100, 100) },
            { op: "create", element: { ...sized("f2", 600, 600, 100, 100), frameId: "board" } },
            { op: "create", element: { ...at(610, 610), id: "kid", frameId: "f2" } },
         ],
         "sub",
      );
      const ids = ops.map((o) => (o.op === "create" ? frameIdOf(o.element) : null));
      expect(ids).toEqual(["inner", "sub", "f2"]);
   });

   it("placeCreates: a wrap's new frame is not put in one of the elements it wraps", () => {
      const flat: CanvasDoc = {
         version: 1,
         elements: [sized("big", 0, 0, 1000, 1000), rect("y", 1100, 400)],
      };
      const r = wrapOps(flat, ["big", "y"])!;
      // Its center is in "big", which it wraps: by place it would be in "big" (a cycle).
      expect(frameAt(flat, { x: 600, y: 500 })?.id).toBe("big");
      const placed = placeCreates(flat, r.ops);
      const made = placed[0]!;
      expect(made.op === "create" && frameIdOf(made.element)).toBeFalsy();
      expect(fid(applyOps(flat, placed).doc, "big")).toBe(r.frame.id);
   });

   it("refitOps with open: members move between its frames and never leave it", () => {
      const out = applyOps(doc, [{ op: "move", ids: ["m"], dx: 600, dy: 600 }]).doc;
      expect(refitOps(out, ["m"])).toEqual([]);
      expect(refitOps(out, ["m"], "sub")).toEqual([
         { op: "update", id: "m", patch: { frameId: "sub" } },
      ]);
      const back = applyOps(doc, [{ op: "move", ids: ["loose"], dx: -500, dy: -500 }]).doc;
      expect(refitOps(back, ["loose"], "sub")).toEqual([
         { op: "update", id: "loose", patch: { frameId: "inner" } },
      ]);
   });

   it("clipBox: the box all open ancestors share, up to a subcanvas", () => {
      const nested: CanvasDoc = {
         version: 1,
         elements: [
            sized("a", 0, 0, 400, 400),
            sized("b", 300, 100, 400, 200, "a"),
            rect("c", 350, 150, "b"),
            rect("free", 0, 0),
         ],
      };
      expect(clipBox(nested, "c")).toEqual({ x: 300, y: 100, w: 100, h: 200 });
      expect(clipBox(nested, "b")).toEqual({ x: 0, y: 0, w: 400, h: 400 });
      expect(clipBox(nested, "free")).toBeNull();
      // In a subcanvas: clipped to "inner", not to the subcanvas.
      expect(clipBox(doc, "m")).toEqual({ x: 0, y: 0, w: 400, h: 300 });
      expect(clipBox(doc, "inner")).toBeNull();
   });

   it("descendantEls: all below, in z-order", () => {
      expect(descendantEls(doc, "sub").map((e) => e.id)).toEqual(["inner", "m", "loose"]);
   });
});
