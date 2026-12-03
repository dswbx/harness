import { errText, isCommandError, type SessionApi } from "@harness/api";

// Notes: a `note` element's Markdown (and an `html` element's HTML) is a file in the Session's `panels/`
// folder (ADR 0023, plan Decision 7), so the Agent edits it with its own file tools. The board reads it with `panelSourceRead`,
// writes the user's edits with `panelSourceWrite` (with the hash it read: never over a newer change),
// and re-reads on `panelSourceChanged`.

type NotesApi = Pick<SessionApi, "panelSourceRead" | "panelSourceWrite" | "panelSourceChanged">;

/** Where new note and html files go, in `panels/`. */
export const NOTE_DIR = "canvas";
/** Quiet time before an edit is written. */
const WRITE_MS = 300;

/**
 * One note file as this window knows it. `loading`: not read yet. `missing`: there is no such file.
 * `version` grows when the content changed from outside (the Agent, another window), so an open
 * editor loads it again; the user's own edits do not change it.
 */
export type NoteFile = {
   status: "loading" | "ready" | "missing" | "error";
   content: string;
   /** sha256 of the file as last read or written (`""`: none). */
   hash: string;
   /** The file's absolute path, once read. */
   abs: string | null;
   error: string | null;
   version: number;
   /** The last edit could not be written because the file changed elsewhere: it was reloaded. */
   conflict: boolean;
};

const LOADING: NoteFile = {
   status: "loading",
   content: "",
   hash: "",
   abs: null,
   error: null,
   version: 0,
   conflict: false,
};

/** The kinds of panel files the board shows: a note's Markdown, an html element's HTML. */
export type PanelFileKind = "md" | "html";

/** A new note's (or html file's) name: unique in practice (time and a random part). */
export function newNotePath(kind: PanelFileKind = "md"): string {
   const rand = Math.floor(Math.random() * 36 ** 4).toString(36);
   return `${NOTE_DIR}/${kind === "html" ? "html" : "note"}-${Date.now().toString(36)}${rand}.${kind}`;
}

const kindOf = (path: string): PanelFileKind => (/\.html?$/i.test(path) ? "html" : "md");

/** The note (and html) files of one Session in this webview. */
export class NoteFiles {
   private readonly files = new Map<string, NoteFile>();
   private readonly listeners = new Set<() => void>();
   private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
   /** Edits not yet written, by path. */
   private readonly unsaved = new Map<string, string>();
   /**
    * The write running or queued per path: writes of one file run one at a time, so each sends the
    * hash the last one got (two at once would make the second conflict with the first).
    */
   private readonly writing = new Map<string, Promise<void>>();
   private unsubscribe: Promise<() => void> | null = null;
   private tick = 0;

   constructor(private readonly api: NotesApi) {}

   readonly subscribe = (l: () => void) => {
      this.listeners.add(l);
      return () => void this.listeners.delete(l);
   };

   /** Grows with every change of any note (for `useSyncExternalStore` over several notes). */
   readonly version = () => this.tick;

   /** The note as known now; starts reading it the first time. */
   get(path: string): NoteFile {
      const f = this.files.get(path);
      if (f) return f;
      this.files.set(path, LOADING);
      void this.read(path);
      return LOADING;
   }

   /** The note's text when it was read (search, `canvas_get`). */
   text(path: string): string | undefined {
      const f = this.files.get(path);
      return f?.status === "ready" ? f.content : undefined;
   }

   /** Reads the notes not read yet; resolves when all are known. */
   async load(paths: Iterable<string>): Promise<void> {
      await Promise.all(
         [...new Set(paths)].map((p) => {
            const f = this.files.get(p);
            return f && f.status !== "loading" ? undefined : this.read(p);
         }),
      );
   }

   /**
    * Makes a note file with `content` and returns its path. Never overwrites: a taken name (or `path`)
    * is refused by the core, then a new name is tried.
    */
   async create(content: string, path?: string, kind: PanelFileKind = "md"): Promise<string> {
      for (let tries = 0; ; tries++) {
         const p = path ?? newNotePath(kind);
         try {
            const hash = await this.api.panelSourceWrite(p, content, "");
            this.set(p, { ...LOADING, status: "ready", content, hash });
            void this.read(p);
            return p;
         } catch (e) {
            if (path || tries >= 2 || !isCommandError(e, "conflict")) throw e;
         }
      }
   }

   /**
    * A new file with the text `path` has now (unsaved edits too; empty when it is missing), for a
    * copied note or html element. Same kind (`.md` or `.html`). Returns the new file's path.
    */
   async copy(path: string): Promise<string> {
      await this.load([path]);
      return this.create(this.files.get(path)?.content ?? "", undefined, kindOf(path));
   }

   /**
    * Writes `content` now, over the file as last read (the Agent's `set.markdown` or `set.html`).
    * Throws when it could not be written, e.g. the file changed elsewhere since it was read.
    */
   async replace(path: string, content: string): Promise<void> {
      await this.load([path]);
      this.edit(path, content);
      await this.write(path);
      const f = this.files.get(path);
      if (f?.conflict) throw new Error(`${path} changed elsewhere: read it and try again`);
      if (f?.error) throw new Error(`${path} could not be written: ${f.error}`);
   }

   /** The user changed the note: shown at once, written after a short pause. */
   edit(path: string, content: string) {
      const f = this.files.get(path) ?? LOADING;
      this.unsaved.set(path, content);
      this.set(path, { ...f, content, conflict: false });
      clearTimeout(this.timers.get(path));
      this.timers.set(
         path,
         setTimeout(() => void this.write(path), WRITE_MS),
      );
   }

   /** Writes unsaved edits now; resolves when every write (also one already running) is done. */
   async flush(): Promise<void> {
      await Promise.all([...this.unsaved.keys()].map((p) => this.write(p)));
      await Promise.all(this.writing.values());
   }

   /** How many notes have edits not written yet. */
   get unsavedCount(): number {
      return this.unsaved.size;
   }

   /** Stops listening for changes (the board is not on screen); `resume` reads the notes again. */
   pause() {
      void this.unsubscribe?.then((off) => off());
      this.unsubscribe = null;
   }

   /** After `pause`: reads every known note again (changes made meanwhile) and listens again. */
   resume() {
      for (const p of this.files.keys()) if (!this.unsaved.has(p)) void this.read(p);
   }

   dispose() {
      for (const t of this.timers.values()) clearTimeout(t);
      this.pause();
   }

   private set(path: string, f: NoteFile) {
      this.files.set(path, f);
      this.tick++;
      for (const l of this.listeners) l();
   }

   private listen() {
      this.unsubscribe ??= this.api.panelSourceChanged((name) => {
         // Unsaved edits win until they are written; a conflict then reloads.
         if (this.files.has(name) && !this.unsaved.has(name)) void this.read(name);
      });
   }

   private async read(path: string): Promise<void> {
      this.listen();
      const before = this.files.get(path) ?? LOADING;
      try {
         const r = await this.api.panelSourceRead(path);
         if (this.unsaved.has(path)) return;
         const cur = this.files.get(path) ?? before;
         if (cur.status === "ready" && cur.hash === r.hash && cur.abs === r.path) return;
         const outside = cur.status !== "loading" && cur.hash !== r.hash;
         this.set(path, {
            ...cur,
            status: "ready",
            content: r.content,
            hash: r.hash,
            abs: r.path,
            error: null,
            version: cur.version + (outside ? 1 : 0),
         });
      } catch (e) {
         if (this.unsaved.has(path)) return;
         const cur = this.files.get(path) ?? before;
         const missing = isCommandError(e, "not_found");
         this.set(path, {
            ...cur,
            status: missing ? "missing" : "error",
            content: "",
            hash: "",
            error: missing ? null : errText(e),
            version: cur.version + (cur.status === "ready" ? 1 : 0),
         });
      }
   }

   /** Queues a write of the path's unsaved text after the write already running for it. */
   private write(path: string): Promise<void> {
      clearTimeout(this.timers.get(path));
      this.timers.delete(path);
      const next = (this.writing.get(path) ?? Promise.resolve()).then(() => this.writeNow(path));
      this.writing.set(path, next);
      void next.then(() => {
         if (this.writing.get(path) === next) this.writing.delete(path);
      });
      return next;
   }

   /** Writes the latest unsaved text with the latest known hash (no other write of it runs). */
   private async writeNow(path: string): Promise<void> {
      const content = this.unsaved.get(path);
      if (content === undefined) return;
      const f = this.files.get(path) ?? LOADING;
      try {
         // A missing file is made again ("": it must still be missing).
         const hash = await this.api.panelSourceWrite(path, content, f.hash);
         if (this.unsaved.get(path) === content) this.unsaved.delete(path);
         const cur = this.files.get(path) ?? f;
         this.set(path, { ...cur, status: "ready", hash, error: null });
      } catch (e) {
         if (!isCommandError(e, "conflict")) {
            this.set(path, { ...(this.files.get(path) ?? f), error: errText(e) });
            return;
         }
         // Changed elsewhere (the Agent edited it; never our own write, they run in order): its
         // version wins, the editor reloads.
         this.unsaved.delete(path);
         await this.read(path);
         const cur = this.files.get(path) ?? f;
         this.set(path, { ...cur, version: cur.version + 1, conflict: true });
      }
   }
}
