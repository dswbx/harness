import type { TaskDep, TaskDepKind, TaskSummary } from "@harness/api";
import { bindable, liveBox, type Sizes } from "../doc/geometry";
import { makeTaskCard, TASK_CARD_SIZE } from "../doc/make";
import type { CanvasDoc, TaskElement } from "../doc/schema";

// Dependency Lines (ADR 0040): drawn from the tasks' `deps`, not saved in the board. One line A -> B
// for each `{ id: A }` in `B.deps` when both tasks have a card: B waits on A. A task with two cards
// (an old file, an Agent edit) gets its lines at its first card.

type DepTask = Pick<TaskSummary, "id" | "deps">;
/** The task list by id. */
type Tasks = ReadonlyMap<string, DepTask>;

/** A line between two task cards (`from`, `to`: card ids). `id` never clashes with an element id. */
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

/**
 * `deps` with a dependency on `id` of `kind`: added at the end, or its kind changed in place. Null
 * when `deps` has it already (no change).
 */
export function withDep(deps: readonly TaskDep[], id: string, kind: TaskDepKind): TaskDep[] | null {
   const cur = deps.find((d) => d.id === id);
   if (cur?.kind === kind) return null;
   return cur ? deps.map((d) => (d.id === id ? { id, kind } : d)) : [...deps, { id, kind }];
}

/** `deps` without the dependency on `id`; null when it has none. */
export function withoutDep(deps: readonly TaskDep[], id: string): TaskDep[] | null {
   return deps.some((d) => d.id === id) ? deps.filter((d) => d.id !== id) : null;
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

/** How many columns further left `placeLeftOf` looks for free room. */
const TRIES = 8;

/**
 * New cards for `taskIds`, to the left of the card `cardId`: one column, centered on the card's
 * middle, in the first column left of it that covers no element (else right next to it). Empty
 * when the card is gone.
 */
export function placeLeftOf(
   doc: CanvasDoc,
   cardId: string,
   taskIds: readonly string[],
   sizes?: Sizes,
): TaskElement[] {
   const card = doc.elements.find((e) => e.id === cardId);
   if (!card || !taskIds.length) return [];
   const [w, h] = TASK_CARD_SIZE;
   const height = taskIds.length * h + (taskIds.length - 1) * GAP.y;
   const top = card.y + card.h / 2 - height / 2;
   const boxes = doc.elements.filter((e) => bindable(e)).map((e) => liveBox(e, sizes));
   const free = (x: number) =>
      !boxes.some((b) => b.x < x + w && x < b.x + b.w && b.y < top + height && top < b.y + b.h);
   const near = card.x - GAP.x - w;
   let x = near;
   for (let i = 0; i < TRIES && !free(x); i++) x -= w + GAP.x;
   if (!free(x)) x = near;
   return taskIds.map((id, i) => makeTaskCard(id, x, top + i * (h + GAP.y)));
}
