import { type ChangeCounts, countChanges } from "../doc/changes";
import type { CanvasStore } from "../store";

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

/**
 * One Turn's changes to the board. `anchor`: the transcript row it shows under (the last row when
 * the Turn ended). `keys`: the undo steps the changes are in.
 */
export type Receipt = {
   id: string;
   anchor: string;
   label: string;
   counts: ChangeCounts;
   keys: string[];
   undone: boolean;
};

/**
 * The Turn receipts of a Session's board, in this webview: kept with the store (one per store), so
 * they stay when the View is shown again, and go on reload as the undo steps do.
 */
export class Receipts {
   private list: Receipt[] = [];
   /** Per origin (Thread id): the newest Agent group seq a receipt took. */
   private readonly taken = new Map<string, number>();
   private readonly listeners = new Set<() => void>();

   constructor(private readonly store: CanvasStore) {}

   readonly subscribe = (l: () => void) => {
      this.listeners.add(l);
      return () => void this.listeners.delete(l);
   };

   readonly get = (): readonly Receipt[] => this.list;

   /**
    * A Turn of `origin`'s Agent ended: its changes since the last receipt become one receipt under
    * row `anchor` (none when the board did not change), and its next changes are a new undo step.
    */
   endTurn(origin: string, anchor: string): Receipt | null {
      this.store.endAgentStep(origin);
      const groups = this.store
         .agentGroupsAfter(this.taken.get(origin) ?? 0)
         .filter((g) => g.origin === origin);
      const last = groups.at(-1);
      if (!last) return null;
      this.taken.set(origin, last.seq);
      const counts = countChanges(groups.flatMap((g) => g.ops));
      const label = receiptLabel(counts);
      if (!label) return null;
      const receipt: Receipt = {
         id: `receipt:${last.seq}`,
         anchor,
         label,
         counts,
         keys: [...new Set(groups.map((g) => g.undoKey))],
         undone: false,
      };
      this.set([...this.list, receipt]);
      return receipt;
   }

   /** Undoes a receipt's changes (newest step first); false when nothing was left to undo. */
   undo(id: string): boolean {
      const r = this.list.find((x) => x.id === id);
      if (!r || r.undone) return false;
      let any = false;
      for (const key of [...r.keys].reverse()) any = this.store.undoStep(key) || any;
      this.set(this.list.map((x) => (x.id === id ? { ...x, undone: true } : x)));
      return any;
   }

   private set(list: Receipt[]) {
      this.list = list;
      for (const l of this.listeners) l();
   }
}

const all = new WeakMap<CanvasStore, Receipts>();

/** The receipts of a store's board. */
export function receiptsOf(store: CanvasStore): Receipts {
   let r = all.get(store);
   if (!r) {
      r = new Receipts(store);
      all.set(store, r);
   }
   return r;
}
