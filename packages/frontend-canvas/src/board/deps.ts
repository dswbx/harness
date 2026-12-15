import type { TaskDepKind, TaskSummary } from "@harness/api";
import { bindable, liveBox, type Sizes } from "../doc/geometry";
import { makeTaskCard, TASK_CARD_SIZE } from "../doc/make";
import type { CanvasDoc, TaskElement } from "../doc/schema";

// Dependency Lines (ADR 0041): drawn from the tasks' `deps`, not saved in the board. One line A -> B
// for each `{ id: A }` in `B.deps` when both tasks have a card: B waits on A. A task with two cards
// (an old file, an Agent edit) gets its lines at its first card.

type DepTask = Pick<TaskSummary, "id" | "deps">;
/** The task list by id. */
type Tasks = ReadonlyMap<string, DepTask>;

/** A line between two task cards (`from`, `to`: card ids). `id` never clashes with an element id. */
/** How a Dependency Line runs: a step line (round corners) from card edge to card edge, one head. */
export const DEP_ROUTE = { route: "step", bend: 0, heads: "end" } as const;

export type DepLine = { id: string; from: string; to: string; kind: TaskDepKind };

const PREFIX = "dep:";
/** The edge id of the line from task `a` to task `b` (B waits on A). */
export const depLineId = (a: string, b: string) => `${PREFIX}${a}>${b}`;
/** Whether a React Flow edge id is a Dependency Line (not an element). */
export const isDepLine = (id: string) => id.startsWith(PREFIX);

/** The tasks of a Dependency Line id: `from` (waited on) and `to` (waits); null for another id. */
export function depLineTasks(id: string): { from: string; to: string } | null {
   if (!isDepLine(id)) return null;
   const [from, to] = id.slice(PREFIX.length).split(">");
   return from && to ? { from, to } : null;
}

/** The first card of each task on the board, by task id. */
export function cardsByTask(doc: CanvasDoc): Map<string, string> {
   const cards = new Map<string, string>();
   for (const e of doc.elements)
      if (e.type === "task" && !cards.has(e.taskId)) cards.set(e.taskId, e.id);
   return cards;
}

/** The Dependency Lines of the board: both tasks exist and have a card. In card order, then deps order. */
export function depEdges(doc: CanvasDoc, tasks: Tasks): DepLine[] {
   const cards = cardsByTask(doc);
   const lines: DepLine[] = [];
   const seen = new Set<string>();
   for (const [b, to] of cards) {
      for (const d of tasks.get(b)?.deps ?? []) {
         const from = cards.get(d.id);
         const id = depLineId(d.id, b);
         if (!from || !tasks.has(d.id) || seen.has(id)) continue;
         seen.add(id);
         lines.push({ id, from, to, kind: d.kind });
      }
   }
   return lines;
}

/** The tasks `taskId` waits on (either kind) that exist but have no card on the board, in deps order. */
export function depsNotOnBoard(doc: CanvasDoc, tasks: Tasks, taskId: string): string[] {
   const cards = cardsByTask(doc);
   const ids = (tasks.get(taskId)?.deps ?? []).map((d) => d.id);
   return [...new Set(ids)].filter((id) => tasks.has(id) && !cards.has(id));
}

/** Room between the card and the cards placed left of it, and between those cards. */
const GAP = { x: 80, y: 24 };

/** How many columns further out `placeColumn` looks for free room. */
const TRIES = 8;

/**
 * Top left corners for `count` boxes of size `w` x `h`, to the left of the element `cardId`: one
 * column, centered on its middle, in the first column left of it that covers no element (else right
 * next to it). Empty when the element is gone. `side` "right": the same to its right.
 */
export function placeColumn(
   doc: CanvasDoc,
   cardId: string,
   count: number,
   size: { w: number; h: number },
   sizes?: Sizes,
   side: "left" | "right" = "left",
): { x: number; y: number }[] {
   const el = doc.elements.find((e) => e.id === cardId);
   if (!el || !count) return [];
   const card = liveBox(el, sizes);
   const { w, h } = size;
   const height = count * h + (count - 1) * GAP.y;
   const top = card.y + card.h / 2 - height / 2;
   const boxes = doc.elements.filter((e) => bindable(e)).map((e) => liveBox(e, sizes));
   const free = (x: number) =>
      !boxes.some((b) => b.x < x + w && x < b.x + b.w && b.y < top + height && top < b.y + b.h);
   const dir = side === "left" ? -1 : 1;
   const near = side === "left" ? card.x - GAP.x - w : card.x + card.w + GAP.x;
   let x = near;
   for (let i = 0; i < TRIES && !free(x); i++) x += dir * (w + GAP.x);
   if (!free(x)) x = near;
   return Array.from({ length: count }, (_, i) => ({ x, y: top + i * (h + GAP.y) }));
}

/** New cards for `taskIds` in one column left of the element `cardId` (`placeColumn`). */
export function placeLeftOf(
   doc: CanvasDoc,
   cardId: string,
   taskIds: readonly string[],
   sizes?: Sizes,
): TaskElement[] {
   const [w, h] = TASK_CARD_SIZE;
   const spots = placeColumn(doc, cardId, taskIds.length, { w, h }, sizes);
   return spots.map((p, i) => makeTaskCard(taskIds[i]!, p.x, p.y));
}
