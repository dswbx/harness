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
