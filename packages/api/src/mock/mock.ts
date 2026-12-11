import { CommandError, toCommandError } from "../errors";
import type {
   AgentInfo,
   AppEvent,
   BranchPrefix,
   Command,
   CommandResult,
   Editor,
   Event,
   EventKind,
   FrontendAnswer,
   FrontendToolDecl,
   LogPage,
   McpServerDef,
   PermissionRule,
   SemanticState,
   SessionSummary,
   StartupNotice,
   VoiceLive,
   VoiceTurnTimeline,
   WorkspaceInfo,
} from "../generated";
import type {
   TerminalOutput,
   Transport,
   Unsubscribe,
   VoiceStartOptions,
} from "../transport/transport";
import { mockAccounts, seedAccounts } from "./agentAccounts";
import { mockAgentSettings, seedAgentSettings } from "./agentSettings";
import { mockUpdates, updatesSnapshot } from "./agentUpdates";
import { demoAgents, KESTREL_REGISTRY, updatingAgents } from "./fixtures/agents";
import { MOCK_REGISTRY } from "./fixtures/registry";
import { seedSessions } from "./fixtures/sessions";
import { mockShared } from "./fixtures/shared";
import { mockNotes, mockTasks } from "./fixtures/tasks";
import { handlers } from "./handlers";
import type { MockApp } from "./handlers/apps";
import { mockInstructions } from "./handlers/instructions";
import type { MockNote } from "./handlers/note";
import { type MockRecording, startVoice } from "./handlers/voice";
import { withSideMode } from "./sideMode";

declare global {
   interface Window {
      /** Manual testing in the browser mock: asks the UI to answer a Frontend Tool that `replies`. */
      __harnessMockFrontendRequest?: (
         sessionId: string,
         tool: string,
         input: unknown,
         threadId?: string,
         /** The calling Turn; default the Thread's running Turn, as the core (null when none runs). */
         turnId?: string | null,
      ) => Promise<FrontendAnswer>;
      /** Manual testing in the browser mock: writes a panel source file, as the Agent's Edit would. */
      __harnessMockPanelWrite?: (sessionId: string, name: string, content: string) => void;
      /** Writes a file of a mock Session's `frontend/` as if from outside the app (e.g. the Agent). */
      __harnessMockFrontendWrite?: (sessionId: string, path: string, content: string) => void;
      /** Manual testing in the browser mock: writes a Shared Artifact's content, as an editor would. */
      __harnessMockSharedWrite?: (id: string, content: string) => void;
   }
}

/**
 * Browser-only Transport for development without Tauri. Sessions start with `fixture`
 * replayed as their log; prompts get a canned streamed answer.
 */
export class MockTransport implements Transport {
   /** @internal */
   logs = new Map<string, Event[]>();
   /** @internal */
   sessions: SessionSummary[] = [];
   /** The automatic title of a Session renamed on purpose: `ResetSessionTitle` restores it. */
   autoTitles = new Map<string, string>();
   private subs = new Map<string, Set<(e: Event) => void>>();
   private lagHandlers = new Map<(e: Event) => void, () => void>();
   /** @internal */
   n = 0;
   /** @internal */
   rules: PermissionRule[] = [];
   /** @internal */
   ruleN = 0;
   /** @internal */
   installed: AgentInfo[] = [];
   /** @internal */
   mcp: McpServerDef[] = [];
   /** Per-session Frontend state files. @internal */
   frontendFiles = new Map<string, Map<string, string>>();
   /** Files a Frontend added (`FrontendAddFiles`) by `${session}/${path}`; `data` is base64, empty for a path input. @internal */
   addedFiles = new Map<string, { mime: string; data: string }>();
   /** Added files "opened in the default app" (`FrontendOpenFile`), as `${session}/${path}` (tests). */
   openedFiles: string[] = [];
   /** Per-session panel source files written with `__harnessMockPanelWrite` (else `MOCK_PANEL_SOURCES`). @internal */
   panelFiles = new Map<string, Map<string, string>>();
   /** When each of them was written, by `${session}/${name}`. @internal */
   panelMtimes = new Map<string, number>();
   /** @internal */
   cardN = 0;
   /** @internal */
   states = new Map<string, unknown>();
   /** @internal */
   editor: Editor | null = null;
   /** @internal */
   worktreeDir = ".harness";
   /** @internal */
   branchPrefix: BranchPrefix = { type: "harness" };
   /** The prefix `branchPrefix` gives now (`""`: none). @internal */
   resolvedBranchPrefix(): string {
      const p = this.branchPrefix;
      if (p.type === "github_user") return "octocat";
      if (p.type === "custom") return p.prefix;
      return "harness";
   }
   /** @internal */
   appSettings: Record<string, unknown> = {};
   /** The mock has a Linear key from the start; `LinearClearKey` removes it. @internal */
   linearKey = true;
   /** Linear cannot be reached: the status stays connected with an error, lookups and searches fail. @internal */
   linearOffline = false;
   /** Custom Instructions by "global" or repository folder. @internal */
   instructions = mockInstructions();
   /** Shared Artifacts by id (ADR 0024). @internal */
   shared = new Map(mockShared().map((a) => [a.meta.id, a]));
   /** Tasks by id (ADR 0028). @internal */
   tasks = new Map(mockTasks().map((t) => [t.id, t]));
   /**
    * Terminal output the Search finds as live hits, by `session:terminal id` (the core scans its
    * replay buffers; the mock shell keeps none). @internal
    */
   terminalText = new Map<string, string>();
   /**
    * Search answers `Indexing` this many more times before `Ready` (`?searchIndexing` sets 1; a
    * rebuild sets 2). @internal
    */
   searchIndexing =
      typeof location !== "undefined" && new URLSearchParams(location.search).has("searchIndexing")
         ? 1
         : 0;
   /** Semantic search (v2): a state `?semantic=` holds fixed (null: none). @internal */
   semanticForced: SemanticState | null = null;
   /**
    * When semantic search was turned on: Search walks Downloading → Loading → Embedding → Ready from
    * then. Null: on from the start (Ready) or off. @internal
    */
   semanticSince: number | null = null;
   /** The number of the next new Task. @internal */
   taskN = this.tasks.size + 1;
   /** Task asset bytes by `<task id>/<name>`. @internal */
   taskAssets = new Map<string, { mime: string; data: string }>();
   /** Session Notes by Session id (ADR 0028). @internal */
   notes = new Map<string, MockNote>(mockNotes());
   /** What "Open in editor" was asked to open (tests). */
   opened: { path: string | null; line: number | null }[] = [];
   /** Stored attachment path -> pasted bytes (path inputs have no bytes in the browser). @internal */
   attachments = new Map<string, { mime: string; data: string }>();
   /** Registry id -> installed version. @internal */
   installedVersions = new Map<string, string>();
   /** The ACP Registry the mock lists (`?agents=updating` adds entries). @internal */
   registry = [...MOCK_REGISTRY];
   /** Agent update checks, prefs and jobs. @internal */
   updates = mockUpdates();
   /** Per-Agent options, env rows, secrets and running processes. @internal */
   agentSettings = mockAgentSettings();
   accounts = mockAccounts();
   /** @internal */
   commitN = 0;
   /** @internal */
   ahead = new Map<string, number>();
   /** @internal */
   committed = new Set<string>();
   /** Settings files that "did not load", handed out once by `TakeNotices`. @internal */
   notices: StartupNotice[] = [];
   /** @internal */
   readOnly = new Set<string>();
   /** @internal */
   restoreFailed = new Set<string>();
   /** Turns in flight per Session, over all its Threads (the core's agent slot counts them). @internal */
   turns = new Map<string, number>();
   /** @internal */
   sideN = 0;
   /** @internal */
   sideForked = new Map<string, boolean>();
   /** Side Threads started without the conversation (`source: "fresh"`). @internal */
   sideFresh = new Set<string>();
   private appSubs = new Set<(e: AppEvent) => void>();
   /** @internal */
   frontendRequests = new Map<
      string,
      { resolve: (answer: FrontendAnswer) => void; claimed: boolean }
   >();
   /** A pretend shell per Terminal tab (key `session:id`): echoes input, `exit` ends it. */
   /** @internal */
   terminals = new Map<string, Set<(o: TerminalOutput) => void>>();
   private terminalLine = new Map<string, string>();
   private terminalTabs = new Map<string, { next: number; ids: number[] }>();
   /** Apps' runtime state by `session:id` (ADR 0035); their definitions are in the log. @internal */
   apps = new Map<string, MockApp>();
   /** Voice Recordings by id (ADR 0047). @internal */
   voiceRecordings = new Map<string, MockRecording>();
   /** @internal */
   voiceN = 0;
   /** When voice input was turned on (the pretend download starts). Null: on from the start. @internal */
   voiceSince: number | null = null;
   /** Recordings the next `TurnStarted` lists (a prompt that carries them). @internal */
   nextTurnVoice: { ids: string[]; timelines: VoiceTurnTimeline[] } | null = null;

   constructor(
      /** @internal */
      readonly fixture: Event[],
      /** @internal */
      readonly frontends: {
         id: string;
         name: string;
         version: string;
         frontend_tools?: FrontendToolDecl[];
      }[],
   ) {
      if (typeof window !== "undefined") {
         window.__harnessMockFrontendRequest = (sessionId, tool, input, threadId, turnId) =>
            this.frontendRequest(sessionId, tool, input, threadId, turnId);
         window.__harnessMockPanelWrite = (sessionId, name, content) =>
            this.writePanelFile(sessionId, name, content);
         window.__harnessMockFrontendWrite = (sessionId, path, content) =>
            this.writeFrontendFile(sessionId, path, content);
         window.__harnessMockSharedWrite = (id, content) => {
            const a = this.shared.get(id);
            if (!a) return;
            a.content = content;
            a.mtime = Date.now();
            a.meta.updated_ms = a.mtime;
            this.emitApp({ type: "SharedArtifactChanged", id });
         };
      }
      seedSessions(this);
   }

   /**
    * Semantic search on, in one state, for previews (`?semantic=downloading|loading|embedding|ready|failed`).
    * Turning it off or on in Settings drops the forced state.
    */
   seedSemantic(kind: string) {
      const forced: Record<string, SemanticState | null> = {
         downloading: { type: "Downloading", done: 62_000_000, total: 140_000_000 },
         loading: { type: "Loading" },
         embedding: { type: "Embedding", done: 1240, total: 8000 },
         ready: null,
         failed: {
            type: "Failed",
            error: "Download failed: the file does not match its checksum. Nothing was installed.",
         },
      };
      if (!(kind in forced)) return;
      this.appSettings.search = { semantic: true };
      this.semanticForced = forced[kind] ?? null;
   }

   /**
    * Installed Agents for previews (`?agents=demo|updating|failed`): see `fixtures/agents.ts`.
    * - `demo`: Claude one version behind the registry, Codex current.
    * - `updating`: four updates at once: Claude downloading (40%), Codex waiting for 2 working
    *   Sessions, OpenCode and Kestrel available; a check announces them 2 s after load (the toast).
    * - `failed`: Claude's update failed its check (kept the old version); Codex 0.10.0 is skipped.
    */
   seedAgents(kind: "demo" | "updating" | "failed") {
      const now = Date.now();
      this.installed = kind === "updating" ? updatingAgents(now) : demoAgents(now);
      for (const a of this.installed)
         if (a.source?.type === "registry" && a.version)
            this.installedVersions.set(a.source.registry_id, a.version);
      seedAgentSettings(this, kind);
      if (kind === "demo") {
         seedAccounts(this);
         return;
      }
      const u = this.updates;
      u.checked_ms = now - 12 * 60_000;
      this.registry = [
         ...this.registry.map((r) => (r.id === "codex-acp" ? { ...r, version: "0.10.0" } : r)),
         ...(kind === "updating" ? [KESTREL_REGISTRY] : []),
      ];
      if (kind === "failed") {
         u.states.set("claude-acp", {
            type: "failed",
            error: "The conformance check of v1.2.0 failed: the Agent did not answer `initialize`.",
         });
         u.skipped = { "codex-acp": ["0.10.0"] };
         return;
      }
      u.states.set("claude-acp", { type: "downloading", percent: 40 });
      u.states.set("codex-acp", { type: "waiting", sessions: 2 });
      u.busy.set("codex-acp", 2);
      setTimeout(() => {
         for (const x of updatesSnapshot(this).updates)
            u.announced.add(`${x.agent_id}@${x.latest}`);
         this.emitApp({
            type: "AgentUpdatesChanged",
            updates: updatesSnapshot(this),
            announce: u.prefs.notify,
         });
      }, 2000);
   }

   /** @internal */
   addQuickSession(id: string, title: string, frontend_id: string, agent_id = "codex") {
      const workspace: WorkspaceInfo = {
         repo_root: null,
         source_folder: `/Users/me/.harness/quick/${id}`,
         worktree_branch: null,
         base_branch: null,
         branch: null,
         pr: null,
         pr_state: null,
         pr_checks: null,
      };
      this.addSession(id, title, frontend_id, false, `/Users/me/.harness/quick/${id}`, workspace);
      const s = this.sessions.at(-1)!;
      s.quick = true;
      s.agent_id = agent_id;
   }

   /** @internal */
   addSession(
      id: string,
      title: string,
      frontend_id: string,
      replay = true,
      folder = "/tmp/mock",
      workspace?: WorkspaceInfo,
   ) {
      this.sessions.push({
         id,
         title,
         frontend_id,
         agent_id: "codex",
         folder,
         created_ms: Date.now(),
         updated_ms: Date.now(),
         status: "idle",
         archived: false,
         quick: false,
         unused: false,
         unseen: false,
         title_explicit: false,
         workspace: workspace ?? {
            repo_root: folder,
            source_folder: folder,
            worktree_branch: null,
            base_branch: null,
            branch: "main",
            pr: null,
            pr_state: null,
            pr_checks: null,
         },
      });
      const mainId = this.fixture.find(
         (e) => e.kind.type === "ThreadStarted" && e.kind.main,
      )?.thread_id;
      this.logs.set(
         id,
         replay
            ? this.fixture.map((e) => ({
                 ...e,
                 session_id: id,
                 kind: e.thread_id === mainId ? withSideMode(e.kind) : e.kind,
              }))
            : [],
      );
      // Like the core, every log starts with SessionCreated and the Main Thread (a fixture has its own).
      if (!replay || !mainId) {
         this.emit(
            id,
            { type: "SessionCreated", title, frontend_id, agent_id: "codex", folder },
            null,
         );
         this.emit(id, { type: "ThreadStarted", agent_id: "codex", main: true }, `${id}-main`);
      }
   }

   /** The Session's Main Thread id: the one its `ThreadStarted` with `main` set opened. @internal */
   mainThread(sid: string): string {
      const main = this.logs.get(sid)?.find((e) => e.kind.type === "ThreadStarted" && e.kind.main);
      if (!main?.thread_id) throw new CommandError("internal", `Session ${sid} has no Main Thread`);
      return main.thread_id;
   }

   /** @internal */
   session(id: string) {
      const s = this.sessions.find((x) => x.id === id);
      if (!s) throw new CommandError("not_found", `unknown session ${id}`);
      return s;
   }

   /**
    * From the session's Main Thread unless `threadId` says otherwise (fixture logs carry real ids),
    * in its running Turn unless `turnId` says otherwise.
    */
   private frontendRequest(
      sessionId: string,
      tool: string,
      input: unknown,
      threadId?: string,
      turnId?: string | null,
   ) {
      const request_id = `mock-request-${++this.n}`;
      const thread_id = threadId ?? this.mainThread(sessionId);
      const turn_id = turnId === undefined ? this.runningTurn(sessionId, thread_id) : turnId;
      return new Promise<FrontendAnswer>((resolve) => {
         this.frontendRequests.set(request_id, { resolve, claimed: false });
         this.emitApp({
            type: "FrontendRequest",
            session_id: sessionId,
            request_id,
            thread_id,
            turn_id,
            frontend_id: this.session(sessionId).frontend_id,
            tool,
            input,
            last_seq: this.logs.get(sessionId)?.at(-1)?.seq ?? 0,
         });
      });
   }

   /** The Thread's running Turn, as the core's `thread_running_turn`: null when none runs. */
   private runningTurn(sessionId: string, threadId: string): string | null {
      for (const e of [...(this.logs.get(sessionId) ?? [])].reverse()) {
         if (e.thread_id !== threadId) continue;
         if (e.kind.type === "TurnEnded") return null;
         if (e.kind.type === "TurnStarted") return e.kind.turn_id;
      }
      return null;
   }

   /** @internal */
   emit(sessionId: string, kind: EventKind, thread_id?: string | null) {
      const log = this.logs.get(sessionId)!;
      if (thread_id === undefined) thread_id = this.mainThread(sessionId);
      if (kind.type === "ConfigOptionsChanged" && thread_id === this.mainThread(sessionId))
         kind = withSideMode(kind);
      if (kind.type === "TurnStarted" && this.nextTurnVoice) {
         kind = {
            ...kind,
            voice: this.nextTurnVoice.ids,
            voice_timelines: this.nextTurnVoice.timelines,
         };
         this.nextTurnVoice = null;
      }
      const e: Event = {
         v: 1,
         seq: log.length,
         session_id: sessionId,
         thread_id,
         ts_ms: Date.now(),
         kind,
      };
      log.push(e);
      this.subs.get(sessionId)?.forEach((f) => f(e));
   }

   async execute(cmd: Command): Promise<CommandResult> {
      try {
         return await this.executeInner(cmd);
      } catch (e) {
         throw toCommandError(e);
      }
   }

   private async executeInner(cmd: Command): Promise<CommandResult> {
      const handle = handlers[cmd.type] as (
         m: MockTransport,
         c: Command,
      ) => Promise<CommandResult> | CommandResult;
      return handle(this, cmd);
   }

   /** Writes a panel source file, as the Agent's Write tool or `PanelSourceWrite` would; the watcher's event follows. @internal */
   writePanelFile(sessionId: string, name: string, content: string) {
      const m = this.panelFiles.get(sessionId) ?? new Map<string, string>();
      m.set(name, content);
      this.panelFiles.set(sessionId, m);
      this.panelMtimes.set(`${sessionId}/${name}`, Date.now());
      this.emitApp({ type: "PanelSourceChanged", session_id: sessionId, name });
   }

   /**
    * Writes a file of a Session's `frontend/` and sends `FrontendFileChanged`, like the core's watcher
    * (which reports the app's own writes too). Tests call it to write from outside. @internal
    */
   writeFrontendFile(sessionId: string, path: string, content: string) {
      const m = this.frontendFiles.get(sessionId) ?? new Map<string, string>();
      m.set(path, content);
      this.frontendFiles.set(sessionId, m);
      this.emitApp({ type: "FrontendFileChanged", session_id: sessionId, path });
   }

   /** @internal */
   emitApp(e: AppEvent) {
      this.appSubs.forEach((f) => f(e));
   }

   async subscribeApp(onEvent: (e: AppEvent) => void): Promise<Unsubscribe> {
      this.appSubs.add(onEvent);
      return () => this.appSubs.delete(onEvent);
   }

   /** @internal */
   tabs(sessionId: string) {
      let t = this.terminalTabs.get(sessionId);
      if (!t) this.terminalTabs.set(sessionId, (t = { next: 1, ids: [1] }));
      return t;
   }

   /** @internal */
   endTerminal(sessionId: string, terminalId: number, code: number | null) {
      const key = `${sessionId}:${terminalId}`;
      this.terminals.get(key)?.forEach((f) => f({ exit: code }));
      this.terminals.delete(key);
      this.terminalLine.delete(key);
   }

   private terminalOut(key: string, text: string) {
      const bytes = new TextEncoder().encode(text);
      this.terminals.get(key)?.forEach((f) => f(bytes));
   }

   /** @internal */
   terminalInput(sessionId: string, terminalId: number, data: string) {
      const key = `${sessionId}:${terminalId}`;
      let line = this.terminalLine.get(key) ?? "";
      for (const ch of data) {
         if (ch === "\r") {
            if (line.trim() === "exit") {
               this.endTerminal(sessionId, terminalId, 0);
               this.emitApp({ type: "TerminalsChanged", session_id: sessionId });
               return;
            }
            this.terminalOut(key, `\r\n${line ? `mock: ${line}\r\n` : ""}\x1b[32m~\x1b[0m $ `);
            line = "";
         } else if (ch === "\x7f") {
            if (line) this.terminalOut(key, "\b \b");
            line = line.slice(0, -1);
         } else if (ch >= " ") {
            line += ch;
            this.terminalOut(key, ch);
         }
      }
      this.terminalLine.set(key, line);
   }

   async attachTerminal(
      sessionId: string,
      terminalId: number,
      _cols: number,
      _rows: number,
      onOutput: (o: TerminalOutput) => void,
   ): Promise<Unsubscribe> {
      const key = `${sessionId}:${terminalId}`;
      let set = this.terminals.get(key);
      if (!set) {
         this.terminals.set(key, (set = new Set()));
         queueMicrotask(() =>
            this.terminalOut(
               key,
               "Mock terminal (browser). Type `exit` to end.\r\n\x1b[32m~\x1b[0m $ ",
            ),
         );
         this.emitApp({ type: "TerminalsChanged", session_id: sessionId });
      }
      onOutput({ replay: new Uint8Array() });
      set.add(onOutput);
      return () => set.delete(onOutput);
   }

   async voiceStart(
      sessionId: string,
      opts: VoiceStartOptions,
      onLive: (l: VoiceLive) => void,
   ): Promise<string> {
      return startVoice(this, sessionId, opts, onLive);
   }

   async voiceAudio(recordingId: string, _firstSample: number, pcm: Uint8Array): Promise<void> {
      const rec = this.voiceRecordings.get(recordingId);
      if (!rec?.running) throw new CommandError("not_found", `no running recording ${recordingId}`);
      rec.samples += pcm.length / 2;
   }

   /** Page limits of `readLogPage`, as the core's (`log::PAGE_EVENTS`, `PAGE_BYTES`). @internal */
   pageEvents = 2000;
   /** @internal */
   pageBytes = 1 << 20;

   async readLogPage(sessionId: string, fromSeq: number, toSeq: number | null): Promise<LogPage> {
      const log = this.logs.get(sessionId);
      if (!log) throw new Error(`unknown session ${sessionId}`);
      // The mock log has no gaps: Event `seq` is its index.
      const end = toSeq ?? log.length;
      const stop = Math.min(end, log.length);
      const events: Event[] = [];
      let bytes = 0;
      for (let i = Math.max(0, fromSeq); i < stop && events.length < this.pageEvents; i++) {
         bytes += JSON.stringify(log[i]).length;
         if (events.length > 0 && bytes > this.pageBytes) break;
         events.push(log[i]!);
      }
      const next = events.at(-1)?.seq ?? fromSeq;
      return { events, end, more: events.length > 0 && next + 1 < stop };
   }

   async subscribe(
      sessionId: string,
      fromSeq: number,
      onEvent: (e: Event) => void,
      onLagged?: () => void,
   ): Promise<Unsubscribe> {
      const log = this.logs.get(sessionId) ?? [];
      log.filter((e) => e.seq >= fromSeq).forEach(onEvent);
      let set = this.subs.get(sessionId);
      if (!set) this.subs.set(sessionId, (set = new Set()));
      set.add(onEvent);
      if (onLagged) this.lagHandlers.set(onEvent, onLagged);
      return () => {
         set.delete(onEvent);
         this.lagHandlers.delete(onEvent);
      };
   }

   /** Test hook: the core drops every subscriber of the Session as lagging (like a slow View). */
   dropSubscribersAsLagged(sessionId: string): void {
      const set = this.subs.get(sessionId);
      if (!set) return;
      for (const f of [...set]) {
         set.delete(f);
         const lagged = this.lagHandlers.get(f);
         this.lagHandlers.delete(f);
         lagged?.();
      }
   }
}
