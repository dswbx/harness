import { errText, isCommandError, type SessionApi } from "@harness/api";
import { useSyncExternalStore } from "react";
import { type Applied, applyOps, type Op } from "./doc/ops";
import { emptyDoc, parse, serialize } from "./doc/parse";
import type { CanvasDoc } from "./doc/schema";
import { UndoHistory } from "./doc/undo";

/** The Canvas Document's file, relative to `frontend/`. */
export const CANVAS_FILE = "canvas.json";
/** Quiet time before a change is written. */
const DEBOUNCE_MS = 300;
/** Write tries after a conflict before the store waits for the next change. */
const MAX_TRIES = 3;

type CanvasApi = Pick<
   SessionApi,
   "sessionId" | "frontendReadFile" | "frontendWrite" | "frontendFileChanged"
>;

/**
 * `loading`: before the first read. `broken`: the file is there but does not parse (or a newer
 * version wrote it); it is kept as it is and nothing is written until the user calls `recover`.
 * `unreadable`: the file could not be read at all; `recover` tries again.
 */
export type CanvasStatus = "loading" | "ready" | "broken" | "unreadable";

export type CanvasSnapshot = {
   status: CanvasStatus;
   doc: CanvasDoc;
   /** Why the status is `broken` or `unreadable`, or why the last write failed. */
   error: string | null;
   canUndo: boolean;
   canRedo: boolean;
};

/** Refused: the document cannot change while the file is broken or unread. */
export class CanvasNotReady extends Error {
   constructor(status: CanvasStatus) {
      super(`the board is ${status}`);
      this.name = "CanvasNotReady";
   }
}

/**
 * The Canvas Document of one Session in this webview: the View and the canvas tools both use it.
 * Holds the document in memory and writes it to `frontend/canvas.json` ~300 ms after the last change,
 * with `base_hash` so it never overwrites a change made elsewhere: on `conflict` it reloads the file,
 * applies its unwritten ops again, and writes again. A change from outside (`FrontendFileChanged`,
 * hash not the one it last wrote or read) reloads the document the same way. A missing file is an
 * empty document. A broken file is never overwritten silently: `recover` first keeps a copy
 * (`canvas.broken-<ms>.json` in `frontend/`), then writes the document in memory. A write that fails
 * for another reason sets `error` and is tried again with the next change (or `flush`).
 */
export class CanvasStore {
   private snap: CanvasSnapshot = {
      status: "loading",
      doc: emptyDoc(),
      error: null,
      canUndo: false,
      canRedo: false,
   };
   private readonly listeners = new Set<() => void>();
   private readonly history = new UndoHistory();
   /** Op groups applied in memory and not yet in a written file. */
   private pending: Op[][] = [];
   /** Hash of the file the document is based on: `""` for none. */
   private baseHash = "";
   /** File I/O runs one task at a time, in order. */
   private chain: Promise<void> = Promise.resolve();
   private timer: ReturnType<typeof setTimeout> | undefined;
   private unsubscribe: Promise<() => void> | null = null;
   private loaded = false;

   constructor(
      private readonly api: CanvasApi,
      private readonly debounceMs = DEBOUNCE_MS,
   ) {}

   readonly subscribe = (listener: () => void) => {
      this.listeners.add(listener);
      return () => {
         this.listeners.delete(listener);
      };
   };

   readonly getSnapshot = () => this.snap;

   /** Reads the file and starts listening for changes; once. */
   load(): Promise<void> {
      if (!this.loaded) {
         this.loaded = true;
         this.unsubscribe ??= this.api.frontendFileChanged((path) => {
            if (path === CANVAS_FILE) void this.run(() => this.reload());
         });
         void this.run(() => this.reload());
      }
      return this.chain;
   }

   /**
    * Applies a group of ops as one change and schedules the write. `undoKey`: merge into the last
    * undo step when it has the same key (one step per gesture or Turn). `undoable: false` for
    * changes the user did not make (the View's measured sizes). Throws `OpError` when an op cannot
    * apply (nothing changes), `CanvasNotReady` unless the status is `ready`.
    */
   apply(ops: Op[], opts: { undoKey?: string; undoable?: boolean } = {}): Applied {
      if (this.snap.status !== "ready") throw new CanvasNotReady(this.snap.status);
      const r = applyOps(this.snap.doc, ops);
      if (opts.undoable ?? true) this.history.record(r.inverse, opts.undoKey);
      this.changed(r.doc, ops);
      return r;
   }

   undo(): boolean {
      return this.step(this.history.undo.bind(this.history));
   }

   redo(): boolean {
      return this.step(this.history.redo.bind(this.history));
   }

   /** Drops the last undo step when it has `undoKey` (see `UndoHistory.drop`). */
   dropUndo(undoKey: string) {
      if (this.history.drop(undoKey)) this.set({});
   }

   /** Writes unwritten changes now; resolves when the file has them (or the write failed). */
   flush(): Promise<void> {
      clearTimeout(this.timer);
      this.timer = undefined;
      return this.run(() => this.write());
   }

   /**
    * After `broken`: keeps a copy of the broken file, then writes the document in memory over it.
    * After `unreadable`: reads the file again.
    */
   recover(): Promise<void> {
      return this.run(async () => {
         if (this.snap.status === "unreadable") return this.reload();
         if (this.snap.status !== "broken") return;
         const cur = await this.api.frontendReadFile(CANVAS_FILE);
         if (cur.content !== null)
            await this.api.frontendWrite(`canvas.broken-${Date.now()}.json`, cur.content, "");
         this.baseHash = await this.api.frontendWrite(
            CANVAS_FILE,
            serialize(this.snap.doc),
            cur.hash,
         );
         this.pending = [];
         this.set({ status: "ready", error: null });
      });
   }

   /** Stops listening and drops a scheduled write (tests; a store otherwise lives with the webview). */
   dispose() {
      clearTimeout(this.timer);
      void this.unsubscribe?.then((off) => off());
   }

   private step(fn: (doc: CanvasDoc) => { doc: CanvasDoc; ops: Op[] } | null): boolean {
      if (this.snap.status !== "ready") return false;
      const r = fn(this.snap.doc);
      if (!r) return false;
      this.changed(r.doc, r.ops);
      return true;
   }

   private changed(doc: CanvasDoc, ops: Op[]) {
      this.pending.push(ops);
      this.set({ doc });
      clearTimeout(this.timer);
      this.timer = setTimeout(() => {
         this.timer = undefined;
         void this.run(() => this.write());
      }, this.debounceMs);
   }

   private set(patch: Partial<CanvasSnapshot>) {
      this.snap = {
         ...this.snap,
         ...patch,
         canUndo: this.history.canUndo,
         canRedo: this.history.canRedo,
      };
      for (const l of this.listeners) l();
   }

   private run(task: () => Promise<void>): Promise<void> {
      this.chain = this.chain.then(task).catch((e) => this.set({ error: errText(e) }));
      return this.chain;
   }

   /**
    * Reads the file. Same hash as the base: nothing changed (e.g. the event of the store's own
    * write). Else the file becomes the document, with the unwritten ops applied on top.
    */
   private async reload() {
      let file: { content: string | null; hash: string };
      try {
         file = await this.api.frontendReadFile(CANVAS_FILE);
      } catch (e) {
         if (this.snap.status === "loading") this.set({ status: "unreadable", error: errText(e) });
         return;
      }
      if (this.snap.status === "ready" && file.hash === this.baseHash) return;
      if (file.content === null) {
         this.baseHash = "";
         return this.rebase(emptyDoc());
      }
      const parsed = parse(file.content);
      if (!parsed.ok) return this.set({ status: "broken", error: parsed.error });
      this.baseHash = file.hash;
      this.rebase(parsed.doc);
   }

   private rebase(doc: CanvasDoc) {
      const next = this.pending.reduce((d, ops) => applyOps(d, ops, { lenient: true }).doc, doc);
      this.set({ status: "ready", doc: next, error: null });
   }

   private async write() {
      for (let tries = 0; tries < MAX_TRIES; tries++) {
         if (this.snap.status !== "ready" || !this.pending.length) return;
         const written = this.pending.length;
         try {
            this.baseHash = await this.api.frontendWrite(
               CANVAS_FILE,
               serialize(this.snap.doc),
               this.baseHash,
            );
         } catch (e) {
            if (!isCommandError(e, "conflict")) return this.set({ error: errText(e) });
            await this.reload();
            continue;
         }
         this.pending.splice(0, written);
         if (this.snap.error) this.set({ error: null });
         return;
      }
   }
}

const stores = new Map<string, CanvasStore>();

/** The Session's store in this webview, made and loaded on first use. */
export function canvasStore(api: CanvasApi): CanvasStore {
   let store = stores.get(api.sessionId);
   if (!store) {
      store = new CanvasStore(api);
      stores.set(api.sessionId, store);
   }
   void store.load();
   return store;
}

/** The Session's Canvas Document and its store, for React. */
export function useCanvas(api: CanvasApi): CanvasSnapshot & { store: CanvasStore } {
   const store = canvasStore(api);
   const snap = useSyncExternalStore(store.subscribe, store.getSnapshot);
   return { ...snap, store };
}
