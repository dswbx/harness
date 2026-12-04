import type { TaskDep } from "@harness/api";
import { applyOps, type Op } from "./ops";
import type { CanvasDoc } from "./schema";

/** How many undo steps are kept. */
const LIMIT = 200;

/**
 * A change of one task's deps made from the board (ADR 0040): undo sets `before` again, redo
 * `after`. The task store holds the deps, not the document.
 */
export type TaskEffect = { taskId: string; before: TaskDep[]; after: TaskDep[] };

/** One undo step: inverse doc ops and task effects (in the order they were made). */
export type Step = { inverse: Op[]; effects?: TaskEffect[]; key?: string };

/** The deps to set on a task, as undo or redo runs a step's effects. */
export type TaskDepsSet = { taskId: string; deps: TaskDep[] };

/**
 * What an undo or redo did: the new document, the doc ops it applied, the task deps to set (after
 * the doc ops), and the step it made (for `forget` when the task store refuses those deps).
 */
export type Undone = { doc: CanvasDoc; ops: Op[]; effects: TaskDepsSet[]; step: Step | null };

/** `add` merged into `old`: one effect per task, `before` from the first, `after` from the last. */
function mergeEffects(old: TaskEffect[], add: TaskEffect[]): TaskEffect[] {
   const out = [...old];
   for (const e of add) {
      const i = out.findIndex((o) => o.taskId === e.taskId);
      if (i < 0) out.push(e);
      else out[i] = { taskId: e.taskId, before: out[i]!.before, after: e.after };
   }
   return out;
}

const lenient = (doc: CanvasDoc, ops: Op[]) =>
   ops.length ? applyOps(doc, ops, { lenient: true }) : { doc, inverse: [] };

/** The deps an undo sets: each effect's `before`, newest first. */
const befores = (s: Step): TaskDepsSet[] =>
   [...(s.effects ?? [])].reverse().map((e) => ({ taskId: e.taskId, deps: e.before }));

/** The deps a redo sets: each effect's `after`, oldest first. */
const afters = (s: Step): TaskDepsSet[] =>
   (s.effects ?? []).map((e) => ({ taskId: e.taskId, deps: e.after }));

/**
 * Undo and redo as stacks of inverse op groups, not copies of the document. One step per gesture
 * or per Agent Turn: `record` with the same `key` as the last step merges into it (a drag records a
 * move per frame under one key). Undo and redo apply leniently: an op whose element is gone (changed
 * outside, then reloaded) is skipped. A step can also hold task effects (dependency changes, ADR
 * 0040): the store runs them after the doc ops.
 */
export class UndoHistory {
   private past: Step[] = [];
   /** Undone steps: `inverse` redoes them; `key` and the rest stay, so a redone step is the same step. */
   private future: Step[] = [];

   get canUndo() {
      return this.past.length > 0;
   }

   get canRedo() {
      return this.future.length > 0;
   }

   /**
    * Records the inverse of a group just applied, and task effects just made. A new change drops
    * the redo steps.
    */
   record(inverse: Op[], key?: string, effects?: TaskEffect[]) {
      if (!inverse.length && !effects?.length) return;
      this.future = [];
      const last = this.past.at(-1);
      if (key !== undefined && last?.key === key) {
         last.inverse = [...inverse, ...last.inverse];
         if (effects?.length) last.effects = mergeEffects(last.effects ?? [], effects);
         return;
      }
      this.past.push({ inverse, key, ...(effects?.length ? { effects } : {}) });
      if (this.past.length > LIMIT) this.past.shift();
   }

   /**
    * Drops the last step when it has `key` (and no redo step came after it): for a gesture that
    * ended as no change, e.g. a new text left empty, which is removed again.
    */
   drop(key: string): boolean {
      if (this.past.at(-1)?.key !== key) return false;
      this.past.pop();
      return true;
   }

   /** Removes `step` from undo and redo (the task store refused its effects). */
   forget(step: Step): boolean {
      for (const list of [this.past, this.future]) {
         const i = list.indexOf(step);
         if (i >= 0) {
            list.splice(i, 1);
            return true;
         }
      }
      return false;
   }

   /** Undoes the last step, or null when there is none. */
   undo(doc: CanvasDoc): Undone | null {
      const step = this.past.pop();
      if (!step) return null;
      const r = lenient(doc, step.inverse);
      const next = { ...step, inverse: r.inverse };
      this.future.push(next);
      return { doc: r.doc, ops: step.inverse, effects: befores(step), step: next };
   }

   /**
    * Undoes every step with `key`, newest first, also under later steps (an Agent Turn's step,
    * undone from its receipt after the user changed more). A step under others is removed from the
    * history and gets no redo step: the steps after it were made on top of it.
    */
   undoKey(doc: CanvasDoc, key: string): Undone | null {
      let cur = doc;
      const ops: Op[] = [];
      const effects: TaskDepsSet[] = [];
      let made: Step | null = null;
      for (let i = this.past.length - 1; i >= 0; i--) {
         const step = this.past[i]!;
         if (step.key !== key) continue;
         const top = i === this.past.length - 1;
         const r = lenient(cur, step.inverse);
         this.past.splice(i, 1);
         if (top) {
            made = { ...step, inverse: r.inverse };
            this.future.push(made);
         }
         cur = r.doc;
         ops.push(...step.inverse);
         effects.push(...befores(step));
      }
      return ops.length || effects.length ? { doc: cur, ops, effects, step: made } : null;
   }

   /** Redoes the last undone step, as `undo`. */
   redo(doc: CanvasDoc): Undone | null {
      const step = this.future.pop();
      if (!step) return null;
      const r = lenient(doc, step.inverse);
      const next = { ...step, inverse: r.inverse };
      this.past.push(next);
      return { doc: r.doc, ops: step.inverse, effects: afters(step), step: next };
   }
}
