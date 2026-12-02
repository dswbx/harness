import {
   type AttachmentInput,
   type CanvasFile,
   errText,
   isCommandError,
   type SessionApi,
} from "@harness/api";
import { cachedImage, cachedImageNow } from "@harness/frontend-kit";
import { useSyncExternalStore } from "react";
import { type Applied, applyOps, type Op } from "./doc/ops";
import { emptyDoc, parse, serialize } from "./doc/parse";
import { type CanvasDoc, NO_TERMINAL } from "./doc/schema";
import { UndoHistory } from "./doc/undo";
import { NoteFiles } from "./notes";

/** The Canvas Document's file, relative to `frontend/`. */
export const CANVAS_FILE = "canvas.json";
/** Quiet time before a change is written. */
const DEBOUNCE_MS = 300;
/** Write tries after a conflict before the store waits for the next change. */
const MAX_TRIES = 3;

type CanvasApi = Pick<
   SessionApi,
   | "sessionId"
   | "frontendReadFile"
   | "frontendWrite"
   | "frontendFileChanged"
   | "frontendReadImage"
   | "addCanvasFiles"
   | "openCanvasFile"
   | "panelSourceRead"
   | "panelSourceWrite"
   | "panelSourceChanged"
   | "terminalOpen"
   | "terminalList"
   | "terminalsChanged"
   | "terminalAttach"
   | "terminalInput"
   | "terminalResize"
   | "terminalAck"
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

/** Who made a change: the user, or the id of the Thread whose Agent made it. */
export const USER = "user";

/**
 * A group of ops an Agent applied (`apply` with an `origin` other than the user): the receipt of a
 * Turn (`chat/receipts.ts`) counts them, the board outlines what they changed. `seq` grows by one per
 * group; `undoKey` is the undo step they are in.
 */
export type AgentGroup = { seq: number; origin: string; undoKey: string; ops: Op[] };

/** How many Agent groups the store keeps for receipts. */
const AGENT_GROUPS = 500;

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
   private agentGroups: AgentGroup[] = [];
   private agentSeq = 0;
   /** Per origin: bumped when its Agent's undo step ends (`endAgentStep`). */
   private readonly agentSteps = new Map<string, number>();
   private readonly agentListeners = new Set<(g: AgentGroup) => void>();
   /** The absolute path of `frontend/`, known after the first read. */
   private dir: string | null = null;
   /** The Markdown files of the board's notes (in `panels/`). */
   readonly notes: NoteFiles;

   constructor(
      /** The Session: also what terminal elements attach with. */
      readonly api: CanvasApi,
      private readonly debounceMs = DEBOUNCE_MS,
   ) {
      this.notes = new NoteFiles(api);
   }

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
         void this.run(() => this.unlinkEndedTerminals());
      }
      return this.chain;
   }

   /**
    * Terminal tabs live while the app runs, and a new run numbers them from 1 again: a terminal
    * element of an earlier run would show a new tab that got its old id. So on load, every terminal
    * element whose tab is not open now (not of this run) gets `NO_TERMINAL` (not an undo step).
    */
   private async unlinkEndedTerminals() {
      if (this.snap.status !== "ready") return;
      const linked = (doc: CanvasDoc) =>
         doc.elements.filter((e) => e.type === "terminal" && e.terminalId !== NO_TERMINAL);
      if (!linked(this.snap.doc).length) return;
      let open: Set<number>;
      try {
         open = new Set((await this.api.terminalList()).map((t) => t.id));
      } catch {
         return; // Not known: the links stay.
      }
      const ops: Op[] = linked(this.snap.doc).flatMap((e) =>
         e.type === "terminal" && !open.has(e.terminalId)
            ? [{ op: "update", id: e.id, patch: { terminalId: NO_TERMINAL } }]
            : [],
      );
      if (ops.length) this.apply(ops, { undoable: false });
   }

   /**
    * Applies a group of ops as one change and schedules the write. `undoKey`: merge into the last
    * undo step when it has the same key (one step per gesture or Turn). `undoable: false` for
    * changes the user did not make (the View's measured sizes). `origin`: the Thread id when an
    * Agent made the change (default the user): it goes in the Agent's current undo step (one per
    * Turn, see `endAgentStep`) unless `undoKey` says otherwise, and is kept as an `AgentGroup`.
    * Throws `OpError` when an op cannot apply (nothing changes), `CanvasNotReady` unless the status
    * is `ready`.
    */
   apply(ops: Op[], opts: { undoKey?: string; undoable?: boolean; origin?: string } = {}): Applied {
      if (this.snap.status !== "ready") throw new CanvasNotReady(this.snap.status);
      const r = applyOps(this.snap.doc, ops);
      const origin = opts.origin ?? USER;
      const agent = origin !== USER;
      const undoKey = opts.undoKey ?? (agent ? this.agentStepKey(origin) : undefined);
      if (opts.undoable ?? true) this.history.record(r.inverse, undoKey);
      this.changed(r.doc, ops);
      if (agent && undoKey !== undefined) {
         const group: AgentGroup = { seq: ++this.agentSeq, origin, undoKey, ops };
         this.agentGroups.push(group);
         if (this.agentGroups.length > AGENT_GROUPS) this.agentGroups.shift();
         for (const l of this.agentListeners) l(group);
      }
      return r;
   }

   /** The undo key of the Agent's changes now: all one step until `endAgentStep`. */
   private agentStepKey(origin: string) {
      return `agent:${origin}:${this.agentSteps.get(origin) ?? 0}`;
   }

   /** Ends the Agent's undo step (its Turn ended): its next change starts a new one. */
   endAgentStep(origin: string) {
      this.agentSteps.set(origin, (this.agentSteps.get(origin) ?? 0) + 1);
   }

   /** The Agent groups kept with a `seq` above `after`, oldest first. */
   agentGroupsAfter(after: number): AgentGroup[] {
      return this.agentGroups.filter((g) => g.seq > after);
   }

   /** The `seq` of the newest Agent group (0: none yet). */
   get lastAgentSeq() {
      return this.agentSeq;
   }

   /** Calls `l` for each Agent group applied from now on. */
   onAgentChange(l: (g: AgentGroup) => void): () => void {
      this.agentListeners.add(l);
      return () => void this.agentListeners.delete(l);
   }

   undo(): boolean {
      return this.step(this.history.undo.bind(this.history));
   }

   redo(): boolean {
      return this.step(this.history.redo.bind(this.history));
   }

   /** Undoes the steps with `undoKey`, also under later steps (a receipt's Undo, see `UndoHistory.undoKey`). */
   undoStep(undoKey: string): boolean {
      return this.step((doc) => this.history.undoKey(doc, undoKey));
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

   // Files on the board (images and files): copied into `frontend/canvas/files/` by the core.

   /** Copies dropped or pasted files into the Session (see `SessionApi.addCanvasFiles`). */
   addFiles(files: AttachmentInput[]): Promise<CanvasFile[]> {
      return this.api.addCanvasFiles(files);
   }

   /** Opens a file of the board (`path` relative to `frontend/`) in its default app. */
   openFile(path: string): Promise<void> {
      return this.api.openCanvasFile(path);
   }

   /** The absolute path of a file in `frontend/`; null before the first read. */
   absPath(path: string): string | null {
      return this.dir === null ? null : `${this.dir}/${path}`;
   }

   private imageKey = (path: string) => `canvas:${this.api.sessionId}:${path}`;

   /** An image of the board as a data URL, read once (a copied file never changes). */
   image(path: string): Promise<string> {
      return cachedImage(this.imageKey(path), () => this.api.frontendReadImage(path));
   }

   /** The image's data URL when it was read already. */
   imageNow(path: string): string | undefined {
      return cachedImageNow(this.imageKey(path))?.url;
   }

   /** Stops listening and drops a scheduled write (tests; a store otherwise lives with the webview). */
   dispose() {
      clearTimeout(this.timer);
      this.notes.dispose();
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
      let file: { content: string | null; hash: string; path: string };
      try {
         file = await this.api.frontendReadFile(CANVAS_FILE);
      } catch (e) {
         if (this.snap.status === "loading") this.set({ status: "unreadable", error: errText(e) });
         return;
      }
      if (file.path.endsWith(`/${CANVAS_FILE}`))
         this.dir = file.path.slice(0, -CANVAS_FILE.length - 1);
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
