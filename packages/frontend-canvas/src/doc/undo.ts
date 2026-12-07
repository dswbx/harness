import type { TaskDep, TaskDepKind } from "@harness/api";
import { applyOps, type Op } from "./ops";
import type { CanvasDoc } from "./schema";

/** How many undo steps are kept. */
const LIMIT = 200;

/**
 * A change of one dependency made from the board (ADR 0041): task `taskId` (B) waits on `dep` (A)
 * with kind `before`, then `after`; null is no such dependency (an add has `before` null, a remove
 * `after` null). Undo sets `before` again and redo `after`, each on the task's deps as they are
 * then: changes made since to other deps stay. The store sets `before` when its write reads the
 * task's deps (`undefined` until then: not read). `dead`: taken out of its step (`forgetEffects`).
 * Undo and redo skip an effect not read or dead: one queued before its write failed changes nothing.
 * The task store holds the deps, not the document.
 */
export type TaskEffect = {
   taskId: string;
   dep: string;
   before: TaskDepKind | null | undefined;
   after: TaskDepKind | null;
   dead?: true;
};

/** Whether undo and redo run `e` (see `TaskEffect`). */
export const liveEffect = (e: TaskEffect) => e.before !== undefined && !e.dead;

/** One undo step: inverse doc ops and task effects (in the order they were made). */
export type Step = { inverse: Op[]; effects?: TaskEffect[]; key?: string };

/**
 * What an undo or redo did: the new document, the doc ops it applied, the task effects to run
 * (after the doc ops, in this order) and which side of them to set (`to`), and the step it made
 * (for `forget` when the task store refuses those changes).
 */
export type Undone = {
   doc: CanvasDoc;
   ops: Op[];
   effects: TaskEffect[];
   to: "before" | "after";
   step: Step | null;
};

const lenient = (doc: CanvasDoc, ops: Op[]) =>
   ops.length ? applyOps(doc, ops, { lenient: true }) : { doc, inverse: [] };

/** The effects an undo runs: newest first. */
const backwards = (s: Step): TaskEffect[] => [...(s.effects ?? [])].reverse();

/**
 * `deps` with each change applied in order: dependency `dep` set to `kind` (added at the end, or its
 * kind changed in place; null: removed). Null when the result is no change.
 */
export function changedDeps(
   deps: readonly TaskDep[],
   changes: readonly { dep: string; kind: TaskDepKind | null }[],
): TaskDep[] | null {
   let next: TaskDep[] = [...deps];
   for (const { dep, kind } of changes) {
      const i = next.findIndex((d) => d.id === dep);
      if (!kind) next = next.filter((d) => d.id !== dep);
      else if (i < 0) next = [...next, { id: dep, kind }];
      else next = next.map((d, j) => (j === i ? { id: dep, kind } : d));
   }
   const same =
      next.length === deps.length &&
      next.every((d, i) => d.id === deps[i]!.id && d.kind === deps[i]!.kind);
   return same ? null : next;
}

/**
 * Undo and redo as stacks of inverse op groups, not copies of the document. One step per gesture
 * or per Agent Turn: `record` with the same `key` as the last step merges into it (a drag records a
 * move per frame under one key). Undo and redo apply leniently: an op whose element is gone (changed
 * outside, then reloaded) is skipped. A step can also hold task effects (dependency changes, ADR
 * 0041): the store runs them after the doc ops.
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
         const merged = mergeMoves(inverse, last.inverse[0]);
         if (merged) {
            // Each step of a drag: one move back by the sum, not one per step.
            last.inverse = [merged, ...last.inverse.slice(1)];
            if (effects?.length) last.effects = [...(last.effects ?? []), ...effects];
            return;
         }
         last.inverse = [...inverse, ...last.inverse];
         if (effects?.length) last.effects = [...(last.effects ?? []), ...effects];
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

   /**
    * Removes `effects` from the steps that hold them (the task store refused them, or they were
    * no change), and a step left with nothing; marks them `dead`, so an undo or redo already
    * running skips them. Whether a step changed.
    */
   forgetEffects(effects: TaskEffect[]): boolean {
      for (const e of effects) e.dead = true;
      const gone = new Set(effects);
      let changed = false;
      for (const list of [this.past, this.future]) {
         for (let i = list.length - 1; i >= 0; i--) {
            const s = list[i]!;
            if (!s.effects?.some((e) => gone.has(e))) continue;
            changed = true;
            s.effects = s.effects.filter((e) => !gone.has(e));
            if (!s.effects.length && !s.inverse.length) list.splice(i, 1);
         }
      }
      return changed;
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
      return { doc: r.doc, ops: step.inverse, effects: backwards(step), to: "before", step: next };
   }

   /**
    * Undoes every step with `key`, newest first, also under later steps (an Agent Turn's step,
    * undone from its receipt after the user changed more). A step under others is removed from the
    * history and gets no redo step: the steps after it were made on top of it.
    */
   undoKey(doc: CanvasDoc, key: string): Undone | null {
      let cur = doc;
      const ops: Op[] = [];
      const effects: TaskEffect[] = [];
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
         effects.push(...backwards(step));
      }
      return ops.length || effects.length
         ? { doc: cur, ops, effects, to: "before", step: made }
         : null;
   }

   /** Redoes the last undone step, as `undo`. */
   redo(doc: CanvasDoc): Undone | null {
      const step = this.future.pop();
      if (!step) return null;
      const r = lenient(doc, step.inverse);
      const next = { ...step, inverse: r.inverse };
      this.past.push(next);
      return {
         doc: r.doc,
         ops: step.inverse,
         effects: step.effects ?? [],
         to: "after",
         step: next,
      };
   }
}

/** `a` (a lone `move`) and `b` as one move, when `b` moves the same ids; else null. */
function mergeMoves(a: Op[], b: Op | undefined): Op | null {
   const m = a.length === 1 ? a[0] : undefined;
   if (m?.op !== "move" || b?.op !== "move") return null;
   if (m.ids.length !== b.ids.length || m.ids.some((id, i) => id !== b.ids[i])) return null;
   return { op: "move", ids: m.ids, dx: m.dx + b.dx, dy: m.dy + b.dy };
}
