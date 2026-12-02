import { type ChangeCounts, countChanges } from "../doc/changes";
import type { AgentGroup, CanvasStore } from "../store";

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
 * One Turn's changes to the board. `anchor`: the transcript row it shows under (the Turn's last
 * row). `keys`: the undo steps the changes are in.
 */
export type Receipt = {
   id: string;
   turn: string;
   anchor: string;
   label: string;
   counts: ChangeCounts;
   keys: string[];
   undone: boolean;
};

/** A transcript row, as far as receipts need it: a user row starts a Turn (`turnId`). */
type Row = { id: string; type: string; turnId?: string };

/**
 * Each Turn's last row in a Thread's rows, by turn id: the rows from the Turn's user row up to the
 * next user row. Rows before the first user row with a `turnId` belong to no Turn.
 */
export function turnAnchors(rows: readonly Row[]): Map<string, string> {
   const out = new Map<string, string>();
   let turn: string | undefined;
   for (const r of rows) {
      if (r.type === "user") turn = r.turnId;
      if (turn) out.set(turn, r.id);
   }
   return out;
}

/**
 * The receipts of one Thread (`origin`): one per Turn of its Agent that changed the board and has
 * ended (not `running`), under that Turn's last row. Pure: from the store's Agent groups, which
 * carry the Turn of each change, so a Turn's receipt does not depend on the board being on screen
 * when the Turn ended. Groups without a Turn get none (they are still their own undo steps).
 */
export function receiptsFor(
   groups: readonly AgentGroup[],
   origin: string,
   anchors: ReadonlyMap<string, string>,
   running: string | null,
   undone: ReadonlySet<string>,
): Receipt[] {
   const byTurn = new Map<string, AgentGroup[]>();
   for (const g of groups) {
      if (g.origin !== origin || !g.turn || g.turn === running) continue;
      byTurn.set(g.turn, [...(byTurn.get(g.turn) ?? []), g]);
   }
   const out: Receipt[] = [];
   for (const [turn, list] of byTurn) {
      const anchor = anchors.get(turn);
      const counts = countChanges(list.flatMap((g) => g.ops));
      const label = receiptLabel(counts);
      if (!anchor || !label) continue;
      const id = receiptId(origin, turn);
      const keys = [...new Set(list.map((g) => g.undoKey))];
      out.push({ id, turn, anchor, label, counts, keys, undone: undone.has(id) });
   }
   return out;
}

const receiptId = (origin: string, turn: string) => `receipt:${origin}:${turn}`;

/**
 * The Turn receipts of a Session's board, in this webview: derived from the store's Agent groups
 * (one per store), so they stay when the View is shown again, and go on reload as the undo steps
 * do. Keeps which receipts were undone; `version` changes with every Agent change and Undo.
 */
export class Receipts {
   private readonly undone = new Set<string>();
   private v = 0;
   private readonly listeners = new Set<() => void>();
   private offStore: (() => void) | null = null;

   constructor(private readonly store: CanvasStore) {}

   readonly subscribe = (l: () => void) => {
      this.listeners.add(l);
      this.offStore ??= this.store.onAgentChange(() => this.bump());
      return () => {
         this.listeners.delete(l);
         if (this.listeners.size) return;
         this.offStore?.();
         this.offStore = null;
      };
   };

   readonly version = () => this.v;

   /** See `receiptsFor`. */
   list(origin: string, anchors: ReadonlyMap<string, string>, running: string | null): Receipt[] {
      return receiptsFor(this.store.agentGroupsAfter(0), origin, anchors, running, this.undone);
   }

   /** Undoes a receipt's changes (newest step first); false when nothing was left to undo. */
   undo(r: Pick<Receipt, "id" | "keys">): boolean {
      if (this.undone.has(r.id)) return false;
      let any = false;
      for (const key of [...r.keys].reverse()) any = this.store.undoStep(key) || any;
      this.undone.add(r.id);
      this.bump();
      return any;
   }

   private bump() {
      this.v++;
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
