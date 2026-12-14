import { describe, expect, it } from "vitest";
import v1 from "../doc/fixtures/v1.json?raw";
import v1Tasks from "../doc/fixtures/v1-tasks.json?raw";
import { makeTaskCard } from "../doc/make";
import { applyOps } from "../doc/ops";
import { parse } from "../doc/parse";
import { type CanvasDoc, TASK_CARD_LIMITS } from "../doc/schema";
import { createFlowMapper, ownerOf, pointEnd, pointId } from "./flow";

const fixture = (): CanvasDoc => {
   const r = parse(v1);
   if (!r.ok) throw new Error(r.error);
   return r.doc;
};

describe("toFlow", () => {
   it("gives the same node and edge objects back for what did not change", () => {
      const toFlow = createFlowMapper();
      const doc = fixture();
      const before = toFlow(doc, [], null);
      const moved = applyOps(doc, [{ op: "move", ids: ["r1"], dx: 5, dy: 0 }]).doc;
      const after = toFlow(moved, [], null);
      const same = (a: { id: string }[], b: { id: string }[]) =>
         b.filter((x) => a.includes(x)).map((x) => x.id);
      const ids = (xs: { id: string }[]) => xs.map((x) => x.id);
      // Only the moved element's node is new; every edge object is kept (arrows read their ends).
      expect(same(before.nodes, after.nodes)).toEqual(ids(after.nodes).filter((id) => id !== "r1"));
      expect(same(before.edges, after.edges)).toEqual(ids(after.edges));
      // Selecting an arrow makes its edge new.
      const arrow = after.edges[0]!.id;
      const sel = toFlow(moved, [arrow], null);
      expect(sel.edges[0]).not.toBe(after.edges[0]);
      expect(sel.edges[0]?.selected).toBe(true);
   });

   it("nodes of a known size carry `measured`, so a rebuilt node keeps its handles (edges stay mounted)", () => {
      const { nodes } = createFlowMapper()(fixture(), [], null);
      const by = (id: string) => nodes.find((n) => n.id === id)!;
      expect(by("a2::to").measured).toEqual({ width: 2, height: 2 });
      expect(by("r1").measured).toEqual({ width: by("r1").width, height: by("r1").height });
      // A text measures itself.
      expect(by("t1").measured).toBeUndefined();
   });

   it("a task card saved outside the limits is drawn clamped; the document keeps its size", () => {
      const doc: CanvasDoc = {
         version: 1,
         elements: [
            { ...makeTaskCard("t1", 0, 0), id: "big", w: 600, h: 200 },
            { ...makeTaskCard("t2", 0, 0), id: "small", w: 50, h: 10 },
         ],
      };
      const { nodes } = createFlowMapper()(doc, [], null);
      const by = (id: string) => nodes.find((n) => n.id === id)!;
      const L = TASK_CARD_LIMITS;
      expect([by("big").width, by("big").height]).toEqual([L.maxW, L.maxH]);
      expect([by("small").width, by("small").height]).toEqual([L.minW, L.minH]);
      expect(by("big").measured).toEqual({ width: L.maxW, height: L.maxH });
      expect(doc.elements[0]).toMatchObject({ w: 600, h: 200 });
   });

   it("task cards are task nodes; Dependency Lines are dep edges under all elements, not selectable", () => {
      const r = parse(v1Tasks);
      if (!r.ok) throw new Error(r.error);
      const lines = [{ id: "dep:t1>t2", from: "task1", to: "task2", kind: "follow_up" as const }];
      const { nodes, edges } = createFlowMapper()(r.doc, [], null, { depLines: lines });
      expect(nodes.find((n) => n.id === "task1")?.type).toBe("task");
      expect(edges[0]).toMatchObject({
         id: "dep:t1>t2",
         type: "dep",
         source: "task1",
         target: "task2",
         selectable: false,
         zIndex: -1,
         data: { kind: "follow_up" },
      });
      expect(edges.map((e) => e.type)).toEqual(["dep", "arrow"]);
   });

   it("maps elements to nodes in z-order and arrows to edges", () => {
      const { nodes, edges } = createFlowMapper()(fixture(), [], null);
      expect(nodes.map((n) => [n.id, n.type, n.zIndex])).toEqual([
         ["r1", "rect", 0],
         ["e1", "ellipse", 1],
         ["t1", "text", 2],
         // a2's loose end: a point node centered on it.
         ["a2::to", "point", 4],
         ["n1", "note", 5],
         ["x1", "terminal", 6],
         ["i1", "image", 7],
         ["f1", "file", 8],
         // Pins are not nodes: the side chat layer draws them.
      ]);
      expect(edges.map((e) => [e.id, e.source, e.target, e.zIndex])).toEqual([
         ["a1", "r1", "e1", 3],
         ["a2", "e1", "a2::to", 4],
      ]);
      const pt = nodes.find((n) => n.id === "a2::to")!;
      expect(pt).toMatchObject({ position: { x: 720, y: 300 }, origin: [0.5, 0.5] });
   });

   it("gives shapes their size; a text only its width, none while it has auto width", () => {
      const doc = fixture();
      const toFlow = createFlowMapper();
      const byId = (d: CanvasDoc) => new Map(toFlow(d, [], null).nodes.map((n) => [n.id, n]));
      const nodes = byId(doc);
      expect(nodes.get("r1")).toMatchObject({
         width: 200,
         height: 120,
         position: { x: 80, y: 80 },
      });
      expect(nodes.get("t1")).toMatchObject({ width: 260 });
      expect(nodes.get("t1")?.height).toBeUndefined();
      const auto = {
         ...doc,
         elements: doc.elements.map((e) => (e.id === "t1" ? { ...e, w: 0 } : e)),
      };
      expect(byId(auto).get("t1")?.width).toBeUndefined();
   });

   it("marks the selection (an arrow's point nodes too) and the element in edit mode", () => {
      const { nodes, edges } = createFlowMapper()(fixture(), ["r1", "a2"], "t1");
      const node = (id: string) => nodes.find((n) => n.id === id)!;
      expect(node("r1").selected).toBe(true);
      expect(node("e1").selected).toBe(false);
      expect(node("a2::to").selected).toBe(true);
      expect(edges.find((e) => e.id === "a2")?.selected).toBe(true);
      expect(node("t1")).toMatchObject({ draggable: false, className: "is-editing" });
      // Unset: the board decides (no drag while Space is held or with the hand tool).
      expect(node("r1").draggable).toBeUndefined();
   });

   it("reuses a node object while nothing about it changed", () => {
      const doc = fixture();
      const toFlow = createFlowMapper();
      const first = toFlow(doc, [], null).nodes;
      const moved = {
         ...doc,
         elements: doc.elements.map((e) => (e.id === "r1" ? { ...e, x: 90 } : e)),
      };
      const second = toFlow(moved, [], null).nodes;
      const same = (id: string) =>
         first.find((n) => n.id === id) === second.find((n) => n.id === id);
      expect(same("r1")).toBe(false);
      expect(same("e1")).toBe(true);
      expect(same("a2::to")).toBe(true);
      // Selecting makes a new object only for the selected node.
      const third = toFlow(moved, ["e1"], null).nodes;
      expect(third.find((n) => n.id === "r1")).toBe(second.find((n) => n.id === "r1"));
      expect(third.find((n) => n.id === "e1")).not.toBe(second.find((n) => n.id === "e1"));
   });

   it("draws an end bound to a missing element as a loose end", () => {
      const doc = fixture();
      const broken = {
         ...doc,
         elements: doc.elements.filter((e) => e.id !== "r1"),
      };
      const { nodes, edges } = createFlowMapper()(broken, [], null);
      expect(edges.find((e) => e.id === "a1")).toMatchObject({ source: "a1::from", target: "e1" });
      expect(nodes.find((n) => n.id === "a1::from")?.position).toEqual({ x: 0, y: 0 });
   });

   it("point ids name their arrow and end", () => {
      expect(pointId("a1", "to")).toBe("a1::to");
      expect(ownerOf("a1::to")).toBe("a1");
      expect(ownerOf("r1")).toBe("r1");
      expect(pointEnd("a1::from")).toBe("from");
      expect(pointEnd("r1")).toBeNull();
   });
});

describe("toFlow: nested frames (ADR 0044)", () => {
   const el = (id: string, type: "frame" | "rect", box: number[], extra = {}) =>
      ({
         id,
         type,
         x: box[0],
         y: box[1],
         w: box[2],
         h: box[3],
         style: {},
         createdAt: 1,
         createdBy: "user",
         ...(type === "frame" ? { name: id } : {}),
         ...extra,
      }) as CanvasDoc["elements"][number];
   // "inner" comes first in z-order, but it is in "outer": it draws in front of it.
   const doc: CanvasDoc = {
      version: 1,
      elements: [
         el("inner", "frame", [300, 100, 400, 200], { frameId: "outer" }),
         el("outer", "frame", [0, 0, 400, 400]),
         el("r", "rect", [350, 150, 100, 60], { frameId: "inner" }),
         el("sub", "frame", [2000, 0, 400, 300], { collapsed: true }),
         el("sin", "frame", [2000, 0, 100, 100], { frameId: "sub" }),
         el("s1", "rect", [2050, 50, 100, 60], { frameId: "sin" }),
      ],
   };
   const by = (nodes: { id: string; zIndex?: number }[], id: string) =>
      nodes.find((n) => n.id === id)!;

   it("open frames by depth, parents behind children, all behind content", () => {
      const { nodes } = createFlowMapper()(doc, [], null);
      const z = (id: string) => by(nodes, id).zIndex!;
      expect(z("outer")).toBeLessThan(z("inner"));
      expect(z("inner")).toBeLessThan(0);
      expect(z("r")).toBeGreaterThanOrEqual(0);
      expect(z("sub")).toBeGreaterThanOrEqual(0);
   });

   it("a member is clipped to the box its open ancestors share; frames too; not while selected", () => {
      const toFlow = createFlowMapper();
      const { nodes } = toFlow(doc, [], null);
      const clip = (id: string) =>
         (by(nodes, id) as { style?: { clipPath?: string } }).style?.clipPath;
      // outer ∩ inner = 300..400 x 100..300: "r" (350..450) is cut 50px on the right.
      expect(clip("r")).toBe("inset(0px 50px 0px 0px)");
      expect(clip("inner")).toBe("inset(0px 300px 0px 0px)");
      expect(clip("outer")).toBeUndefined();
      expect(
         (by(toFlow(doc, ["r"], null).nodes, "r") as { style?: unknown }).style,
      ).toBeUndefined();
   });

   it("a frame's node changes when its place in the depth order changes", () => {
      const toFlow = createFlowMapper();
      const extra = [
         el("top", "frame", [0, 0, 900, 900]),
         el("lone", "frame", [5000, 0, 100, 100]),
      ];
      const withTop = { ...doc, elements: [...extra, ...doc.elements] };
      const before = by(toFlow(withTop, [], null).nodes, "lone");
      // "outer" goes in "top": one more level, so "lone" (top level, unchanged) moves further back.
      const nested = applyOps(withTop, [{ op: "update", id: "outer", patch: { frameId: "top" } }]);
      const nodes = toFlow(nested.doc, [], null).nodes;
      const after = by(nodes, "lone");
      expect(after).not.toBe(before);
      expect(after.zIndex).toBeLessThan(before.zIndex!);
      expect(by(nodes, "top").zIndex).toBeLessThan(by(nodes, "outer").zIndex!);
      expect(by(nodes, "outer").zIndex).toBeLessThan(by(nodes, "inner").zIndex!);
   });

   it("the overlay shows all below its subcanvas, inner frames too, clipped to them", () => {
      const { nodes } = createFlowMapper()(doc, [], null, { only: "sub" });
      expect(nodes.map((n) => n.id)).toEqual(["sin", "s1"]);
      expect((by(nodes, "s1") as { style?: { clipPath?: string } }).style?.clipPath).toBe(
         "inset(0px 50px 10px 0px)",
      );
      expect(by(nodes, "sin").zIndex).toBeLessThan(0);
   });
});

describe("Dependency Lines with frames", () => {
   const el = (id: string, type: string, extra: object = {}) =>
      ({
         id,
         type,
         x: 0,
         y: 0,
         w: 100,
         h: 60,
         style: {},
         createdAt: 1,
         createdBy: "user",
         ...(type === "frame" ? { name: id } : {}),
         ...extra,
      }) as CanvasDoc["elements"][number];
   const line = (
      id: string,
      from: string,
      to: string,
      kind: "blocks" | "follow_up" = "blocks",
   ) => ({
      id: `dep:${id}`,
      from,
      to,
      kind,
   });
   const mk = (collapsed: boolean): CanvasDoc => ({
      version: 1,
      elements: [
         el("f", "frame", { collapsed }),
         el("a", "rect", { frameId: "f" }),
         el("b", "rect", { frameId: "f" }),
         el("out", "rect"),
      ],
   });
   const lines = [line("a>b", "a", "b"), line("a>out", "a", "out"), line("out>b", "out", "b")];

   it("the overlay gets the lines between its members, not the ones leaving it", () => {
      const { edges } = createFlowMapper()(mk(true), [], null, { only: "f", depLines: lines });
      expect(edges.map((e) => [e.id, e.source, e.target])).toEqual([["dep:a>b", "a", "b"]]);
   });

   it("the board maps a line into a collapsed frame to the frame's card, once", () => {
      const { edges } = createFlowMapper()(mk(true), [], null, { depLines: lines });
      // a>b is inside the card; a>out and out>b are different lines.
      expect(edges.map((e) => [e.id, e.source, e.target])).toEqual([
         ["dep:a>out", "f", "out"],
         ["dep:out>b", "out", "f"],
      ]);
      const same = createFlowMapper()(mk(true), [], null, {
         depLines: [
            line("a>out", "a", "out"),
            line("b>out", "b", "out"),
            line("b>out2", "b", "out", "follow_up"),
         ],
      });
      // Two lines meet at the same nodes with the same kind: drawn once, the first id.
      expect(same.edges.map((e) => e.id)).toEqual(["dep:a>out", "dep:b>out2"]);
   });

   it("both ends in the same collapsed frame: no line", () => {
      const { edges } = createFlowMapper()(mk(true), [], null, {
         depLines: [line("a>b", "a", "b")],
      });
      expect(edges).toEqual([]);
   });

   it("Linear lines are read-only edges of type linear, mapped like Dependency Lines", () => {
      const linear = [
         { id: "lin:sub_issue:A>B", from: "a", to: "out", kind: "sub_issue" as const },
         { id: "lin:blocks:A>B", from: "a", to: "b", kind: "blocks" as const },
      ];
      const board = createFlowMapper()(mk(true), [], null, { linearLines: linear });
      expect(board.edges.map((e) => [e.id, e.type, e.source, e.target, e.selectable])).toEqual([
         ["lin:sub_issue:A>B", "linear", "f", "out", false],
      ]);
      const overlay = createFlowMapper()(mk(true), [], null, { only: "f", linearLines: linear });
      expect(overlay.edges.map((e) => [e.id, e.source, e.target])).toEqual([
         ["lin:blocks:A>B", "a", "b"],
      ]);
      // A task line and a Linear line between the same nodes are both drawn.
      const both = createFlowMapper()(mk(false), [], null, {
         depLines: [line("a>b", "a", "b")],
         linearLines: [{ ...linear[1]! }],
      });
      expect(both.edges.map((e) => e.type)).toEqual(["dep", "linear"]);
   });

   it("an open frame leaves the board's lines as they are", () => {
      const { edges } = createFlowMapper()(mk(false), [], null, { depLines: lines });
      expect(edges.map((e) => [e.source, e.target])).toEqual([
         ["a", "b"],
         ["a", "out"],
         ["out", "b"],
      ]);
   });
});
