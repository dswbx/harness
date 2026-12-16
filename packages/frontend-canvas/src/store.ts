import {
   type AddedFile,
   type AttachmentInput,
   errText,
   type IssueEntry,
   isCommandError,
   isLinearUrl,
   isPrUrl,
   type LinkPreview,
   type SessionApi,
   type TaskDep,
   type TaskDepKind,
} from "@harness/api";
import { cachedImage, cachedImageNow } from "@harness/frontend-kit/lib";
import { useEffect, useSyncExternalStore } from "react";
import {
   failedPreview,
   LINK_CARD,
   LINK_CARD_ISSUE,
   LINK_CARD_ISSUE_OLD,
   LINK_CARD_PLAIN,
   LINK_CARD_PR,
   type LiveLink,
   linkSize,
   previewOf,
} from "./doc/link";
import { type Applied, applyOps, type Op } from "./doc/ops";
import { emptyDoc, parse, serialize } from "./doc/parse";
import { type CanvasDoc, type LinkPreviewData, NO_TERMINAL } from "./doc/schema";
import { changedDeps, liveEffect, type TaskEffect, UndoHistory, type Undone } from "./doc/undo";
import { NoteFiles } from "./notes";

/** The Canvas Document's file, relative to `frontend/`. */
export const CANVAS_FILE = "canvas.json";
/** Where dropped and pasted files go, relative to `frontend/` (the paths in documents start with it). */
export const FILES_DIR = "canvas/files";
/** Quiet time before a change is written. */
const DEBOUNCE_MS = 300;
/** Write tries after a conflict before the store waits for the next change. */
const MAX_TRIES = 3;
/** Time without users before a store stops listening (StrictMode and quick switches keep it). */
const SLEEP_MS = 1000;
/** Stores kept asleep (their undo history and receipts) for Sessions not on screen. */
const KEEP_ASLEEP = 8;

type CanvasApi = Pick<
   SessionApi,
   | "sessionId"
   | "frontendRead"
   | "frontendWrite"
   | "frontendFileChanged"
   | "frontendReadImage"
   | "frontendAddFiles"
   | "frontendAddSourceFiles"
   | "frontendCopyFiles"
   | "frontendOpenFile"
   | "frontendLinkPreview"
   | "panelSourceRead"
   | "panelSourceWrite"
   | "panelSourceChanged"
   | "patchState"
   | "prompt"
   | "openPanelSource"
   | "terminalOpen"
   | "terminalClose"
   | "terminalList"
   | "terminalsChanged"
   | "terminalAttach"
   | "terminalInput"
   | "terminalResize"
   | "terminalAck"
   | "updateTask"
   | "readTask"
   | "createTask"
   | "listTasks"
   | "taskStore"
   | "workspace"
   | "gitStatus"
   | "gitDiff"
   | "gitLog"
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
   /**
    * The last write failed (`error` says why; also after `MAX_TRIES` conflicts in a row): the
    * changes are kept in memory and written with the next change, or `flush`.
    */
   saveFailed: boolean;
   canUndo: boolean;
   canRedo: boolean;
};

/** Who made a change: the user, or the id of the Thread whose Agent made it. */
export const USER = "user";

/**
 * A group of ops an Agent applied (`apply` with an `origin` other than the user): the receipt of its
 * Turn (`chat/receipts.ts`) counts them, the board outlines what they changed. `seq` grows by one per
 * group; `turn`: the Turn that made them (null when not known); `undoKey` is the undo step they are in.
 */
export type AgentGroup = {
   seq: number;
   origin: string;
   turn: string | null;
   undoKey: string;
   ops: Op[];
};

/** A change the user made: its ops, the document before and after, and its undo step. */
export type UserChange = { ops: Op[]; before: CanvasDoc; after: CanvasDoc; undoKey?: string };

/** How many Agent groups the store keeps for receipts. */
const AGENT_GROUPS = 500;

/** Refused: the document cannot change while the file is broken or unread. */
export class CanvasNotReady extends Error {
   constructor(status: CanvasStatus) {
      super(`the board is ${status}`);
      this.name = "CanvasNotReady";
   }
}

/** `effects` by task, each task's in their order. */
function byTask(effects: TaskEffect[]): Map<string, TaskEffect[]> {
   const out = new Map<string, TaskEffect[]>();
   for (const e of effects) out.set(e.taskId, [...(out.get(e.taskId) ?? []), e]);
   return out;
}

/** The View's Linear issue cache, as the store sees it. */
export type IssueLookup = { connected: boolean; peek: (key: string) => IssueEntry };

/**
 * The Canvas Document of one Session in this webview: the View and the canvas tools both use it.
 * Holds the document in memory and writes it to `frontend/canvas.json` ~300 ms after the last change
 * (at once while there is no file yet), with `base_hash` so it never overwrites a change made elsewhere: on `conflict` it reloads the file,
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
      saveFailed: false,
      canUndo: false,
      canRedo: false,
   };
   private readonly listeners = new Set<() => void>();
   private readonly history = new UndoHistory();
   /** The last deps write of each task (`writeDeps`): the next one waits for it. */
   private readonly depWrites = new Map<string, Promise<boolean>>();
   /** Op groups applied in memory and not yet in a written file. */
   private pending: Op[][] = [];
   /** Hash of the file the document is based on: `""` for none. */
   private baseHash = "";
   /** File I/O runs one task at a time, in order. */
   private chain: Promise<void> = Promise.resolve();
   private timer: ReturnType<typeof setTimeout> | undefined;
   private unsubscribe: Promise<() => void> | null = null;
   /** Listening and read: false before `load` and while asleep (see `retain`). */
   private loaded = false;
   private users = 0;
   private sleepTimer: ReturnType<typeof setTimeout> | undefined;
   /** Called each time the store fell asleep (the store map drops old ones then). */
   onSleep?: () => void;
   private agentGroups: AgentGroup[] = [];
   private agentSeq = 0;
   private readonly agentListeners = new Set<(g: AgentGroup) => void>();
   private readonly userListeners = new Set<(c: UserChange) => void>();
   /** The absolute path of `frontend/`, known after the first read. */
   private dir: string | null = null;
   /** The files of the board's notes and html elements (in `panels/`). */
   readonly notes: NoteFiles;
   /** The Session State (ADR 0015) as the chats' fold last saw it: what html frames get. */
   private state: unknown = null;
   private readonly stateListeners = new Set<() => void>();
   /** Script errors of html elements' frames, by element id (`canvas_get` gives them). */
   private readonly frameErrors = new Map<string, string[]>();
   /** Who shows the store's short messages (a refused dependency change): the board on screen. */
   private readonly noticeListeners = new Set<(text: string) => void>();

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

   /**
    * Reads the file and starts listening for changes; once, and again after the store slept (a
    * fresh read: the core watches `frontend/` again after an archive, and changes made meanwhile
    * load).
    */
   load(): Promise<void> {
      if (!this.loaded) {
         const first = this.snap.status === "loading";
         this.loaded = true;
         this.unsubscribe ??= this.api.frontendFileChanged((path) => {
            if (path === CANVAS_FILE) void this.run(() => this.reload());
         });
         void this.run(() => this.reload());
         if (first) void this.run(() => this.unlinkEndedTerminals());
         else this.notes.resume();
      }
      return this.chain;
   }

   /**
    * One user of the store (the View, a Request): loads it and keeps it listening until every user
    * released it. Without users for `SLEEP_MS` it sleeps: writes what is unwritten and stops
    * listening, but keeps the document, undo history and Agent groups; the next `retain` reads
    * again. Returns the release.
    */
   retain(): () => void {
      this.users++;
      clearTimeout(this.sleepTimer);
      void this.load();
      let released = false;
      return () => {
         if (released) return;
         released = true;
         this.users--;
         if (this.users > 0) return;
         clearTimeout(this.sleepTimer);
         this.sleepTimer = setTimeout(() => void this.sleep(), SLEEP_MS);
      };
   }

   /** No unwritten changes (board or notes): safe to drop. */
   get idle(): boolean {
      return this.users === 0 && !this.loaded && !this.pending.length && !this.notes.unsavedCount;
   }

   private async sleep() {
      if (this.users > 0 || !this.loaded) return;
      this.loaded = false;
      const off = this.unsubscribe;
      this.unsubscribe = null;
      void off?.then((f) => f());
      this.notes.pause();
      await Promise.all([this.flush(), this.notes.flush()]);
      this.onSleep?.();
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
    * Agent made the change (default the user), `turn`: its Turn (`FrontendRequest.turn_id`). An
    * Agent's change goes in its Turn's undo step (one per Turn, also when the board is not on
    * screen; its own step when the Turn is not known) unless `undoKey` says otherwise, and is kept
    * as an `AgentGroup`. Throws `OpError` when an op cannot apply (nothing changes),
    * `CanvasNotReady` unless the status is `ready`.
    */
   apply(
      ops: Op[],
      opts: { undoKey?: string; undoable?: boolean; origin?: string; turn?: string | null } = {},
   ): Applied {
      if (this.snap.status !== "ready") throw new CanvasNotReady(this.snap.status);
      const r = applyOps(this.snap.doc, ops);
      const origin = opts.origin ?? USER;
      const agent = origin !== USER;
      const turn = opts.turn ?? null;
      const seq = this.agentSeq + 1;
      const undoKey =
         opts.undoKey ?? (agent ? `agent:${origin}:${turn ?? `call-${seq}`}` : undefined);
      const before = this.snap.doc;
      if (opts.undoable ?? true) this.history.record(r.inverse, undoKey);
      this.changed(r.doc, ops);
      if (!agent && (opts.undoable ?? true) && this.userListeners.size)
         for (const l of this.userListeners) l({ ops, before, after: r.doc, undoKey });
      if (agent && undoKey !== undefined) {
         this.agentSeq = seq;
         const group: AgentGroup = { seq, origin, turn, undoKey, ops };
         this.agentGroups.push(group);
         if (this.agentGroups.length > AGENT_GROUPS) this.agentGroups.shift();
         for (const l of this.agentListeners) l(group);
      }
      return r;
   }

   /** The Agent groups kept with a `seq` above `after`, oldest first. */
   agentGroupsAfter(after: number): AgentGroup[] {
      return this.agentGroups.filter((g) => g.seq > after);
   }

   /**
    * Calls `l` for each change the user makes from now on (not an Agent's, not one that is no undo
    * step, such as a measured size). Voice actions listen here while a recording runs.
    */
   onUserChange(l: (c: UserChange) => void): () => void {
      this.userListeners.add(l);
      return () => void this.userListeners.delete(l);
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

   /** Calls `l` with each short message for the user (a dependency change the task store refused). */
   onNotice(l: (text: string) => void): () => void {
      this.noticeListeners.add(l);
      return () => void this.noticeListeners.delete(l);
   }

   private notice(text: string) {
      for (const l of this.noticeListeners) l(text);
   }

   /**
    * Changes tasks' deps from the board (ADR 0041) as an undo step: each change sets dependency
    * `dep` of task `taskId` to `kind` (null: removes it). The step is recorded at once, so an undo
    * right after undoes it; with `undoKey` it joins that step (cards placed in the same gesture).
    * Each task's write reads its current deps first (see `writeDeps`). A refusal (a loop made
    * elsewhere, a deleted task) shows a notice and takes the change out of the step again, as does a
    * change that turns out to be none. Resolves to whether the task store took a change.
    */
   async changeDeps(
      changes: { taskId: string; dep: string; kind: TaskDepKind | null }[],
      undoKey?: string,
   ): Promise<boolean> {
      if (!changes.length) return false;
      // `before` is set when the write reads the deps (undefined: not read, an undo skips it); the
      // undo of this step runs after that write.
      const effects: TaskEffect[] = changes.map((c) => ({
         taskId: c.taskId,
         dep: c.dep,
         before: undefined,
         after: c.kind,
      }));
      this.history.record([], undoKey, effects);
      this.set({});
      const done = await Promise.all(
         [...byTask(effects)].map(async ([taskId, mine]) => {
            try {
               const took = await this.writeDeps(taskId, (deps) => {
                  for (const e of mine) e.before = deps.find((d) => d.id === e.dep)?.kind ?? null;
                  return changedDeps(
                     deps,
                     mine.map((e) => ({ dep: e.dep, kind: e.after })),
                  );
               });
               const none = mine.filter((e) => e.before === e.after);
               if (!took || none.length) this.forgetEffects(took ? none : mine);
               return took;
            } catch (e) {
               this.forgetEffects(mine);
               this.notice(`The dependency could not be changed: ${errText(e)}`);
               return false;
            }
         }),
      );
      return done.some(Boolean);
   }

   private forgetEffects(effects: TaskEffect[]) {
      if (this.history.forgetEffects(effects)) this.set({});
   }

   /**
    * Writes the deps `change` makes of task `taskId`'s current deps (null: no change; resolves to
    * whether it wrote). One write per task at a time, each after the one before it, and each reads
    * the task first: a quick second change keeps the first, and a change made elsewhere since (the
    * task panel, the Agent) stays.
    */
   private writeDeps(
      taskId: string,
      change: (deps: readonly TaskDep[]) => TaskDep[] | null,
   ): Promise<boolean> {
      const run = (this.depWrites.get(taskId) ?? Promise.resolve())
         .catch(() => {})
         .then(async () => {
            const next = change((await this.api.readTask(taskId)).deps ?? []);
            if (!next) return false;
            await this.api.updateTask(taskId, { deps: next });
            return true;
         });
      this.depWrites.set(taskId, run);
      const end = () => {
         if (this.depWrites.get(taskId) === run) this.depWrites.delete(taskId);
      };
      run.then(end, end);
      return run;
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
         const cur = await this.api.frontendRead(CANVAS_FILE);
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

   /** Copies dropped or pasted files into the Session (see `SessionApi.frontendAddFiles`). */
   addFiles(files: AttachmentInput[]): Promise<AddedFile[]> {
      return this.api.frontendAddFiles(FILES_DIR, files);
   }

   /**
    * Copies files an Agent named by path (`sources`: absolute, or relative to the Workspace) into the
    * Session; the core only takes real paths inside the Workspace or the Session Directory.
    */
   addSources(sources: string[]): Promise<AddedFile[]> {
      return this.api.frontendAddSourceFiles(FILES_DIR, sources);
   }

   /** Copies files the Session `from` added (`paths` relative to its `frontend/`) into this one. */
   copyFilesFrom(from: string, paths: string[]): Promise<AddedFile[]> {
      return this.api.frontendCopyFiles(FILES_DIR, from, paths);
   }

   /** The Session this board belongs to. */
   get sessionId(): string {
      return this.api.sessionId;
   }

   readonly subscribeState = (l: () => void) => {
      this.stateListeners.add(l);
      return () => void this.stateListeners.delete(l);
   };

   readonly sessionState = () => this.state;

   private issues: IssueLookup | null = null;

   /** Set by the View: what `canvas_get` and the link preview read of Linear (null: no Linear). */
   setIssueLookup(lookup: IssueLookup | null) {
      this.issues = lookup;
   }

   /** The issue behind a Linear key, from the cache only (never waits for the network). */
   issueOf = (key: string): IssueEntry | undefined =>
      this.issues?.connected ? this.issues.peek(key) : undefined;

   /** Whether `url` shows as a Linear issue: Linear is connected and the URL is an issue's. */
   isIssueUrl = (url: string): boolean => !!this.issues?.connected && isLinearUrl(url);

   private prs = false;

   /** Set by the View: whether PR links show the PR (`gh` signed in). */
   setPrLookup(on: boolean) {
      this.prs = on;
   }

   /** How `url` shows: a Linear issue (Linear connected), a PR (`gh` signed in), else a page (null). */
   liveLink = (url: string): LiveLink | null =>
      this.isIssueUrl(url) ? "issue" : this.prs && isPrUrl(url) ? "pr" : null;

   /**
    * A live link card (`liveLink`: a Linear issue or a PR) still at a default page-card size (with or without an
    * image: a Linear page read without a login has none) shrinks once to the issue or PR card's (not an undo step;
    * the same write as the page card's fit in `readLinkPreview`). A resized card stays.
    */
   fitLiveCard(id: string): void {
      const el = this.snap.doc.elements.find((e) => e.id === id);
      const live = el?.type === "link" ? this.liveLink(el.url) : null;
      if (el?.type !== "link" || !live || this.snap.status !== "ready") return;
      const old = live === "issue" ? LINK_CARD_ISSUE_OLD : [];
      const atDefault = [LINK_CARD, LINK_CARD_PLAIN, ...old].some(
         (d) => el.w === d.w && el.h === d.h,
      );
      if (el.display !== "card" || !atDefault) return;
      const size = live === "issue" ? LINK_CARD_ISSUE : LINK_CARD_PR;
      this.apply([{ op: "update", id, patch: { ...size } }], { undoable: false });
   }

   setSessionState(state: unknown) {
      if (state === this.state) return;
      this.state = state;
      for (const l of this.stateListeners) l();
   }

   /** Notes a script error of an html element's frame (at most 5 different ones per element). */
   reportFrameError(id: string, message: string) {
      const list = this.frameErrors.get(id) ?? [];
      if (list.includes(message) || list.length >= 5) return;
      this.frameErrors.set(id, [...list, message]);
   }

   /** The html element's content changed: its old errors are gone. */
   clearFrameErrors(id: string) {
      this.frameErrors.delete(id);
   }

   frameErrorsOf = (id: string): readonly string[] | undefined => this.frameErrors.get(id);

   /**
    * The preview of a web page for a link element; its image is copied next to the board's files
    * (see `SessionApi.frontendLinkPreview`). `fresh` reads the page again.
    */
   linkPreview(url: string, fresh = false): Promise<LinkPreview> {
      return this.api.frontendLinkPreview(url, { fresh, imageDir: FILES_DIR });
   }

   /** Link elements whose page is being read (`readLinkPreview`). */
   private readonly reading = new Set<string>();

   /**
    * Reads the page of link `id` and keeps its preview in the element (not an undo step: undo would
    * only bring back an older preview). A card keeps the size the user gave it; one at a default size
    * fits what the page has (with or without an image). A page that cannot be read keeps the error,
    * and the card then looks like a link. `fresh`: read the page again, not the core's cache. The one
    * path for links made by the user's paste and by the Agent, with the board on screen or not.
    */
   async readLinkPreview(id: string, fresh = false): Promise<void> {
      const find = () => this.snap.doc.elements.find((e) => e.id === id);
      const el = find();
      if (el?.type !== "link" || this.reading.has(id)) return;
      // A Linear page needs a login: while Linear is connected the card shows the issue instead; a PR shows the PR.
      if (this.liveLink(el.url)) return this.fitLiveCard(id);
      this.reading.add(id);
      let preview: LinkPreviewData;
      try {
         preview = previewOf(await this.linkPreview(el.url, fresh), Date.now());
      } catch (e) {
         preview = failedPreview(errText(e), Date.now());
      } finally {
         this.reading.delete(id);
      }
      const now = find();
      if (now?.type !== "link" || this.snap.status !== "ready") return;
      // The URL changed while the page was read (Edit link): read the new page instead.
      if (now.url !== el.url) return now.preview ? undefined : this.readLinkPreview(id, fresh);
      const atDefault =
         now.display === "card" &&
         now.w === LINK_CARD.w &&
         (now.h === LINK_CARD.h || now.h === LINK_CARD_PLAIN.h);
      const size = atDefault ? linkSize("card", preview) : null;
      this.apply([{ op: "update", id, patch: { preview, ...size } }], { undoable: false });
   }

   /** Opens a file of the board (`path` relative to `frontend/`) in its default app. */
   openFile(path: string): Promise<void> {
      return this.api.frontendOpenFile(path);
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

   /** Stops listening and drops a scheduled write (tests; an old store asleep, see `canvasStore`). */
   dispose() {
      clearTimeout(this.timer);
      clearTimeout(this.sleepTimer);
      this.loaded = false;
      this.notes.dispose();
      void this.unsubscribe?.then((off) => off());
      this.unsubscribe = null;
   }

   /**
    * Runs an undo or redo: its doc ops first, then its task deps through the task store. A refused
    * deps change drops the step (undo and redo) and shows a notice; the doc ops stay.
    */
   private step(fn: (doc: CanvasDoc) => Undone | null): boolean {
      if (this.snap.status !== "ready") return false;
      const r = fn(this.snap.doc);
      if (!r) return false;
      if (r.ops.length) this.changed(r.doc, r.ops);
      else this.set({});
      if (r.effects.length) void this.runEffects(r);
      return true;
   }

   /**
    * Sets each effect's `to` side on its task's current deps (`writeDeps`), in order. An effect not
    * read or forgotten by then (its first write failed) is skipped (`liveEffect`).
    */
   private async runEffects({ effects, to, step }: Undone) {
      try {
         await Promise.all(
            [...byTask(effects)].map(([taskId, mine]) =>
               this.writeDeps(taskId, (deps) => {
                  const live = mine.filter(liveEffect);
                  if (!live.length) return null;
                  return changedDeps(
                     deps,
                     live.map((e) => ({ dep: e.dep, kind: e[to] ?? null })),
                  );
               }),
            ),
         );
      } catch (e) {
         if (step && this.history.forget(step)) this.set({});
         this.notice(`The dependency could not be changed: ${errText(e)}`);
      }
   }

   private changed(doc: CanvasDoc, ops: Op[]) {
      this.pending.push(ops);
      this.set({ doc });
      clearTimeout(this.timer);
      // No file yet: the first change is written at once. A new Quick Session the user leaves right
      // after drawing is then not empty when the app asks the core to discard it. Only the first:
      // with changes unwritten (a write running or failed) the quiet time applies again.
      if (!this.baseHash && this.pending.length === 1 && !this.snap.saveFailed) {
         this.timer = undefined;
         void this.run(() => this.write());
         return;
      }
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
      // Every task is file I/O: a failure leaves changes unwritten.
      this.chain = this.chain
         .then(task)
         .catch((e) => this.set({ error: errText(e), saveFailed: true }));
      return this.chain;
   }

   /**
    * Reads the file. Same hash as the base: nothing changed (e.g. the event of the store's own
    * write). Else the file becomes the document, with the unwritten ops applied on top.
    */
   private async reload() {
      let file: { content: string | null; hash: string; path: string };
      try {
         file = await this.api.frontendRead(CANVAS_FILE);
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
            if (!isCommandError(e, "conflict"))
               return this.set({ error: errText(e), saveFailed: true });
            await this.reload();
            continue;
         }
         this.pending.splice(0, written);
         if (this.snap.error || this.snap.saveFailed) this.set({ error: null, saveFailed: false });
         return;
      }
      // Changed elsewhere on every try (e.g. another writer in a loop): wait for the next change.
      if (this.snap.status === "ready" && this.pending.length)
         this.set({
            error: `the file changed elsewhere ${MAX_TRIES} times in a row`,
            saveFailed: true,
         });
   }
}

/** The stores of this webview by Session id, the most recently used last. */
const stores = new Map<string, CanvasStore>();

/**
 * Drops the oldest stores asleep beyond `KEEP_ASLEEP` (a deleted or archived Session's too): their
 * undo history and receipts go, a later open reads the file again.
 */
function dropOld() {
   const asleep = [...stores].filter(([, s]) => s.idle);
   for (const [id, s] of asleep.slice(0, Math.max(0, asleep.length - KEEP_ASLEEP))) {
      s.dispose();
      stores.delete(id);
   }
}

/** The Session's store in this webview, made and loaded on first use (`retain` it to keep it listening). */
export function canvasStore(api: CanvasApi): CanvasStore {
   let store = stores.get(api.sessionId);
   if (store) stores.delete(api.sessionId);
   else {
      store = new CanvasStore(api);
      store.onSleep = dropOld;
   }
   stores.set(api.sessionId, store);
   void store.load();
   return store;
}

/**
 * The state of the Session's board file and its store, for React; keeps the store listening while
 * mounted. Not the document: a change to it (each step of a drag) does not render the caller again,
 * so the View and everything it holds stay put while only the board's own readers update.
 */
export function useCanvas(
   api: CanvasApi,
): Pick<CanvasSnapshot, "status" | "error" | "saveFailed"> & { store: CanvasStore } {
   const store = canvasStore(api);
   useEffect(() => store.retain(), [store]);
   const status = useSyncExternalStore(store.subscribe, () => store.getSnapshot().status);
   const error = useSyncExternalStore(store.subscribe, () => store.getSnapshot().error);
   const saveFailed = useSyncExternalStore(store.subscribe, () => store.getSnapshot().saveFailed);
   return { status, error, saveFailed, store };
}
