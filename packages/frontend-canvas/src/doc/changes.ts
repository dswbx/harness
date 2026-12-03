import type { Op } from "./ops";

/** What an Agent's ops did to the board, by element id; each id counts once. */
export type ChangeCounts = {
   created: string[];
   moved: string[];
   edited: string[];
   deleted: string[];
};

/** Update fields that only move an element. */
const POSITION = new Set(["x", "y"]);

/**
 * Counts the elements a series of ops changed. An element made and then deleted in the same series
 * counts as nothing; one made and then moved or edited counts as made; one moved or edited and then
 * deleted counts as deleted. An update of only `x` and `y` is a move, any other update an edit;
 * `connect` and `reorder` are edits.
 */
export function countChanges(ops: readonly Op[]): ChangeCounts {
   const created = new Set<string>();
   const moved = new Set<string>();
   const edited = new Set<string>();
   const deleted = new Set<string>();
   const touch = (set: Set<string>, id: string) => {
      if (!created.has(id)) set.add(id);
   };
   for (const op of ops) {
      switch (op.op) {
         case "create":
            created.add(op.element.id);
            deleted.delete(op.element.id);
            break;
         case "move":
            for (const id of op.ids) touch(moved, id);
            break;
         case "update": {
            const keys = [...Object.keys(op.patch), ...(op.unset ?? [])];
            const onlyMove = keys.length > 0 && keys.every((k) => POSITION.has(k));
            touch(onlyMove ? moved : edited, op.id);
            break;
         }
         case "connect":
            touch(edited, op.id);
            break;
         case "reorder":
            for (const id of op.ids) touch(edited, id);
            break;
         case "delete":
            for (const id of op.ids) {
               moved.delete(id);
               edited.delete(id);
               if (created.has(id)) created.delete(id);
               else deleted.add(id);
            }
            break;
      }
   }
   // A move and an edit of the same element: it shows as edited.
   for (const id of edited) moved.delete(id);
   return {
      created: [...created],
      moved: [...moved],
      edited: [...edited],
      deleted: [...deleted],
   };
}

/** The elements to show and outline: made, moved and edited (deleted ones are gone). */
export const changedIds = (c: ChangeCounts): string[] => [...c.created, ...c.moved, ...c.edited];

/** "Canvas: +2 elements, moved 3", or null when nothing changed. */
export function receiptLabel(c: ChangeCounts): string | null {
   const parts: string[] = [];
   if (c.created.length)
      parts.push(`+${c.created.length} ${c.created.length === 1 ? "element" : "elements"}`);
   if (c.moved.length) parts.push(`moved ${c.moved.length}`);
   if (c.edited.length) parts.push(`edited ${c.edited.length}`);
   if (c.deleted.length) parts.push(`deleted ${c.deleted.length}`);
   return parts.length ? `Canvas: ${parts.join(", ")}` : null;
}
