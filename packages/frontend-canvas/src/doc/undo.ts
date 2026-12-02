import { applyOps, type Op } from "./ops";
import type { CanvasDoc } from "./schema";

/** How many undo steps are kept. */
const LIMIT = 200;

type Step = { inverse: Op[]; key?: string };

/**
 * Undo and redo as stacks of inverse op groups, not copies of the document. One step per gesture
 * or per Agent Turn: `record` with the same `key` as the last step merges into it (a drag records a
 * move per frame under one key). Undo and redo apply leniently: an op whose element is gone (changed
 * outside, then reloaded) is skipped.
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

   /** Records the inverse of a group just applied. A new change drops the redo steps. */
   record(inverse: Op[], key?: string) {
      if (!inverse.length) return;
      this.future = [];
      const last = this.past.at(-1);
      if (key !== undefined && last?.key === key) {
         last.inverse = [...inverse, ...last.inverse];
         return;
      }
      this.past.push({ inverse, key });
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

   /** Undoes the last step: the new document and the ops it applied, or null when there is none. */
   undo(doc: CanvasDoc): { doc: CanvasDoc; ops: Op[] } | null {
      const step = this.past.pop();
      if (!step) return null;
      const r = applyOps(doc, step.inverse, { lenient: true });
      this.future.push({ ...step, inverse: r.inverse });
      return { doc: r.doc, ops: step.inverse };
   }

   /**
    * Undoes every step with `key`, newest first, also under later steps (an Agent Turn's step,
    * undone from its receipt after the user changed more). A step under others is removed from the
    * history and gets no redo step: the steps after it were made on top of it.
    */
   undoKey(doc: CanvasDoc, key: string): { doc: CanvasDoc; ops: Op[] } | null {
      let cur = doc;
      const ops: Op[] = [];
      for (let i = this.past.length - 1; i >= 0; i--) {
         const step = this.past[i]!;
         if (step.key !== key) continue;
         const top = i === this.past.length - 1;
         const r = applyOps(cur, step.inverse, { lenient: true });
         this.past.splice(i, 1);
         if (top) this.future.push({ ...step, inverse: r.inverse });
         cur = r.doc;
         ops.push(...step.inverse);
      }
      return ops.length ? { doc: cur, ops } : null;
   }

   /** Redoes the last undone step, as `undo`. */
   redo(doc: CanvasDoc): { doc: CanvasDoc; ops: Op[] } | null {
      const step = this.future.pop();
      if (!step) return null;
      const r = applyOps(doc, step.inverse, { lenient: true });
      this.past.push({ ...step, inverse: r.inverse });
      return { doc: r.doc, ops: step.inverse };
   }
}
