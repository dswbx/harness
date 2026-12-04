import type { TaskDep } from "@harness/api";
import { describe, expect, it } from "vitest";
import v1Tasks from "../doc/fixtures/v1-tasks.json?raw";
import { DEFAULT_STYLE } from "../doc/look";
import { makeShape, makeTaskCard, TASK_CARD_SIZE } from "../doc/make";
import { parse } from "../doc/parse";
import type { CanvasDoc } from "../doc/schema";
import { cardsByTask, depEdges, depLineId, depsNotOnBoard, isDepLine, placeLeftOf } from "./deps";

// The fixture's cards: task1 (t1), task2 (t2), task3 (t3), task4 (t39, no such task), task5 (t2 again).
const doc = (): CanvasDoc => {
   const r = parse(v1Tasks);
   if (!r.ok) throw new Error(r.error);
   return r.doc;
};

const blocks = (id: string): TaskDep => ({ id, kind: "blocks" });
const follows = (id: string): TaskDep => ({ id, kind: "follow_up" });
const tasks = (deps: Record<string, TaskDep[]>) =>
   new Map(Object.entries(deps).map(([id, d]) => [id, { id, deps: d }]));

describe("depEdges", () => {
   it("one line per dep between cards: solid blocks and dashed follow-up kinds", () => {
      // t2 waits on t1; t3 follows t2.
      const lines = depEdges(doc(), tasks({ t1: [], t2: [blocks("t1")], t3: [follows("t2")] }));
      expect(lines).toEqual([
         { id: "dep:t1>t2", from: "task1", to: "task2", kind: "blocks" },
         { id: "dep:t2>t3", from: "task2", to: "task3", kind: "follow_up" },
      ]);
      expect(lines.every((l) => isDepLine(l.id))).toBe(true);
      expect(depLineId("t1", "t2")).toBe("dep:t1>t2");
      expect(isDepLine("task1")).toBe(false);
   });

   it("no line to a task with no card", () => {
      expect(depEdges(doc(), tasks({ t1: [blocks("t7")], t7: [] }))).toEqual([]);
   });

   it("a deleted task: no line to or from its card", () => {
      // t39 has a card but no task; t1's dep on it points at nothing.
      expect(depEdges(doc(), tasks({ t1: [blocks("t39")], t2: [] }))).toEqual([]);
   });

   it("two cards for one task: lines go to the first card", () => {
      const lines = depEdges(doc(), tasks({ t1: [], t2: [blocks("t1")], t3: [blocks("t2")] }));
      expect(lines.map((l) => [l.from, l.to])).toEqual([
         ["task1", "task2"],
         ["task2", "task3"],
      ]);
      expect(cardsByTask(doc()).get("t2")).toBe("task2");
   });
});

describe("+N not on board", () => {
   it("the tasks it waits on that exist and have no card", () => {
      const t = tasks({
         t1: [blocks("t7"), follows("t8"), blocks("t2"), blocks("t9"), blocks("t7")],
         t2: [],
         t7: [],
         t8: [],
      });
      // t2 has a card; t9 does not exist; t7 is named twice.
      expect(depsNotOnBoard(doc(), t, "t1")).toEqual(["t7", "t8"]);
      expect(depsNotOnBoard(doc(), t, "t2")).toEqual([]);
      expect(depsNotOnBoard(doc(), t, "t39")).toEqual([]);
   });

   it("places the new cards in one column left of the card, centered on it, on free room", () => {
      const [w, h] = TASK_CARD_SIZE;
      const card = makeTaskCard("t1", 1000, 0);
      const d: CanvasDoc = { version: 1, elements: [card] };
      const cards = placeLeftOf(d, card.id, ["t7", "t8"]);
      // Centered on the card's middle (66), 80 px left of it.
      const top = Math.round(66 - (2 * h + 24) / 2);
      expect(cards.map((c) => [c.type, c.taskId, c.x, c.y, c.w, c.h])).toEqual([
         ["task", "t7", 1000 - 80 - w, top, w, h],
         ["task", "t8", 1000 - 80 - w, top + h + 24, w, h],
      ]);
      expect(new Set(cards.map((c) => c.id)).size).toBe(2);
      // Something in the way: one column further left.
      d.elements.push(makeShape("rect", { x: 700, y: 0, w: 40, h: 132 }, DEFAULT_STYLE));
      expect(placeLeftOf(d, card.id, ["t7"]).map((c) => c.x)).toEqual([1000 - 2 * (80 + w)]);
      expect(placeLeftOf(d, "gone", ["t7"])).toEqual([]);
      expect(placeLeftOf(d, card.id, [])).toEqual([]);
   });
});
