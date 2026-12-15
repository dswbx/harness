import { describe, expect, it } from "vitest";
import { CommandError } from "../errors";
import type { Command, CommandResult, LinearStatus, Note, SearchHit, Task } from "../generated";
import type { Transport } from "../transport/transport";
import { createSessionApi, folderGit, HarnessClient, type SessionApi } from "./client";

const meta = {
   v: 1,
   id: "a",
   title: "A",
   kind: "md",
   created_ms: 0,
   updated_ms: 0,
   created_by: { session_id: "s1", session_title: "S" },
} as const;

const linearStatus: LinearStatus = {
   connected: false,
   source: null,
   workspace: null,
   user: null,
   teams: [],
   settings: {},
   error: null,
};

const task: Task = {
   v: 1,
   id: "t1",
   title: "T",
   body: "",
   status: "todo",
   priority: "none",
   due: null,
   upstream: null,
   parent_id: null,
   order: 1,
   origin_session_id: null,
   origin_title: null,
   sessions: [],
   assets: [],
   created_ms: 0,
   updated_ms: 0,
   body_updated_ms: 0,
   activity: [],
};

const note: Note = { content: "", hash: "h", updated_ms: null, images: [] };

/** What each Command gets back, so methods that check the result type succeed. Others get `Ok`. */
const replies: Partial<Record<Command["type"], CommandResult>> = {
   ReadAttachment: { type: "Attachment", mime: "text/plain", data: "eA==" },
   ReadTaskAsset: { type: "Attachment", mime: "text/plain", data: "eA==" },
   ListTasks: { type: "Tasks", tasks: [] },
   ReadTask: { type: "Task", task },
   CreateTask: { type: "Task", task },
   UpdateTask: { type: "Task", task },
   MoveTask: { type: "Task", task },
   AddTaskAssets: { type: "Task", task },
   RemoveTaskAsset: { type: "Task", task },
   ReadNote: { type: "Note", note },
   WriteNote: { type: "Note", note },
   VoiceStop: {
      type: "VoiceStopped",
      recording_id: "rec_1",
      text: "make it bigger",
   },
   GetVoiceStatus: {
      type: "VoiceStatus",
      status: { state: { type: "Ready" }, installed: true, download_bytes: 1 },
   },
   AddNoteImages: { type: "Note", note },
   RemoveNoteImage: { type: "Note", note },
   ReadImageFile: { type: "Attachment", mime: "image/png", data: "eA==" },
   FrontendReadImage: { type: "Attachment", mime: "image/png", data: "eA==" },
   FrontendRead: { type: "FrontendFile", content: null, hash: "", path: "/s/frontend/p" },
   FrontendAddFiles: { type: "AddedFiles", files: [] },
   FrontendAddSourceFiles: { type: "AddedFiles", files: [] },
   FrontendCopyFiles: { type: "AddedFiles", files: [] },
   FrontendLinkPreview: {
      type: "LinkPreview",
      preview: {
         url: "https://example.test/",
         title: null,
         description: null,
         site_name: null,
         image: null,
         favicon: null,
         image_file: null,
      },
   },
   FrontendWrite: { type: "FileHash", hash: "h" },
   PanelSourceWrite: { type: "FileHash", hash: "h" },
   StartSideThread: { type: "ThreadStarted", thread_id: "t2", forked: false },
   ListSessions: { type: "Sessions", sessions: [] },
   GitStatus: { type: "GitStatus", status: { files: [] } as never },
   GitDiff: { type: "Diff", diff: { from: "a", to: "b", files: [], patch: "" } },
   GitLog: { type: "GitLog", commits: [] },
   GitShowFile: { type: "FileContent", content: "x" },
   GitCommit: { type: "Committed", commit: "abc" },
   PrContext: { type: "PrContext", session_repo: null, known_repos: [], me: null },
   LookupPrs: { type: "PrLookup", prs: [] },
   SearchPrs: { type: "PrSearch", prs: [] },
   PrDetails: { type: "PrDetails", details: null },
   LinearStatus: { type: "LinearStatus", status: linearStatus },
   LookupIssues: { type: "LinearIssues", issues: [] },
   SearchIssues: { type: "LinearSearch", issues: [] },
   GithubStatus: { type: "GithubStatus", login: "u" },
   BranchPr: { type: "BranchPr", repo: null, pr: null, base: null },
   ClaimFrontendRequest: { type: "Claimed", claimed: true },
   PanelSourceRead: { type: "PanelSource", content: "c", hash: "h", path: "p", mtime_ms: 1 },
   GetEditor: { type: "Editor", editor: null },
   ListApps: { type: "Apps", apps: [] },
   AppLogRead: { type: "AppLog", lines: [], next: 3 },
   ExportPlan: { type: "PlanFile", path: "/p.md" },
   ListSessionFiles: { type: "SessionFiles", files: [], prefix: "" },
   ReadSessionFile: {
      type: "FileLines",
      path: "a",
      start: 1,
      lines: [],
      total: 0,
      scope: "inside",
   },
   GetState: { type: "State", state: {} },
   FrontendList: { type: "Files", files: [] },
   ListTerminals: { type: "Terminals", terminals: [] },
   TerminalOpen: { type: "TerminalOpened", terminal_id: 2 },
   AuthInTerminal: { type: "TerminalOpened", terminal_id: 2 },
   AddComment: {
      type: "Comment",
      comment: { id: "c1", path: "f", line: 1, side: null, code: "c", text: "t", by: "user" },
   },
   ShareArtifact: { type: "SharedArtifactInfo", meta },
   ShareMarkdown: { type: "SharedArtifactInfo", meta },
   AttachSharedArtifact: { type: "SharedArtifactInfo", meta },
   RenameSharedArtifact: { type: "SharedArtifactInfo", meta },
   ListSharedArtifacts: { type: "SharedArtifactList", artifacts: [] },
   SharedArtifactRead: {
      type: "SharedArtifact",
      meta,
      content: "c",
      hash: "h",
      mtime_ms: 1,
      state: {},
      dir: "/d",
   },
};

function recorder(reply?: (cmd: Command) => CommandResult) {
   const sent: Command[] = [];
   const transport: Transport = {
      execute: async (cmd) => {
         sent.push(cmd);
         return reply?.(cmd) ?? replies[cmd.type] ?? { type: "Ok" };
      },
      readLogPage: async () => ({ events: [], end: 0, more: false }),
      subscribe: async () => () => {},
      subscribeApp: async () => () => {},
      attachTerminal: async () => () => {},
   };
   return { sent, transport };
}

type Plain = Exclude<
   keyof SessionApi,
   | "sessionId"
   | "subscribe"
   | "readLogPage"
   | "panelSourceChanged"
   | "frontendFileChanged"
   | "terminalsChanged"
   | "terminalAttach"
   | "appsChanged"
   | "appLogChanged"
   | "sharedChanged"
   | "sharedListChanged"
   | "tasksChanged"
   | "onLinearChanged"
   | "taskStore"
   | "noteChanged"
   | "voiceStart"
   | "voiceAudio"
>;

/** One call per Command-sending method; a new method fails the typecheck until it has a row. */
const calls: Record<Plain, (api: SessionApi) => Promise<unknown>> = {
   prompt: (a) => a.prompt("hi"),
   readAttachment: (a) => a.readAttachment("p"),
   readImageFile: (a) => a.readImageFile("p"),
   cancel: (a) => a.cancel(),
   warmUp: (a) => a.warmUp(),
   continueWithSummary: (a) => a.continueWithSummary("t"),
   startSideThread: (a) => a.startSideThread(),
   resolveSideThread: (a) => a.resolveSideThread("t2", true),
   resolvePermission: (a) => a.resolvePermission("r", "o"),
   setConfigOption: (a) => a.setConfigOption("c", "v"),
   setMode: (a) => a.setMode("m"),
   workspace: (a) => a.workspace(),
   archive: (a) => a.archive(),
   unarchive: (a) => a.unarchive(),
   delete: (a) => a.delete(),
   gitStatus: (a) => a.gitStatus(),
   gitDiff: (a) => a.gitDiff(),
   gitLog: (a) => a.gitLog(),
   gitShowFile: (a) => a.gitShowFile("HEAD", "f"),
   gitCommit: (a) => a.gitCommit("msg"),
   gitPush: (a) => a.gitPush(),
   prContext: (a) => a.prContext(),
   lookupPrs: (a) => a.lookupPrs([{ repo: { owner: "o", name: "n" }, number: 1 }]),
   searchPrs: (a) => a.searchPrs({ owner: "o", name: "n" }),
   prDetails: (a) => a.prDetails({ repo: { owner: "o", name: "n" }, number: 1 }),
   linearStatus: (a) => a.linearStatus(true),
   lookupIssues: (a) => a.lookupIssues(["HAR-1"]),
   searchIssues: (a) => a.searchIssues("fix"),
   branchPr: (a) => a.branchPr(),
   frontendRead: (a) => a.frontendRead("p"),
   panelSourceRead: (a) => a.panelSourceRead("n"),
   panelSourceWrite: (a) => a.panelSourceWrite("n.md", "c", ""),
   openPanelSource: (a) => a.openPanelSource("n.md"),
   openInEditor: (a) => a.openInEditor(),
   getEditor: (a) => a.getEditor(),
   exportPlan: (a) => a.exportPlan("n", "# m", true),
   listSessionFiles: (a) => a.listSessionFiles(),
   readSessionFile: (a) => a.readSessionFile("p"),
   approveSessionFile: (a) => a.approveSessionFile("~/.x/a.md"),
   revokeSessionFile: (a) => a.revokeSessionFile("~/.x/a.md"),
   getState: (a) => a.getState(),
   patchState: (a) => a.patchState([{ op: "remove", path: "/x" }]),
   reportFrontendError: (a) => a.reportFrontendError("t", "i", "m"),
   claimFrontendRequest: (a) => a.claimFrontendRequest("r"),
   answerFrontendRequest: (a) => a.answerFrontendRequest("r", { text: "t" }),
   frontendReadImage: (a) => a.frontendReadImage("p"),
   frontendWrite: (a) => a.frontendWrite("p", "c", "h0"),
   frontendList: (a) => a.frontendList(),
   frontendAddFiles: (a) => a.frontendAddFiles("canvas/files", []),
   frontendAddSourceFiles: (a) => a.frontendAddSourceFiles("canvas/files", ["docs/a.png"]),
   frontendCopyFiles: (a) => a.frontendCopyFiles("canvas/files", "s2", ["canvas/files/a.png"]),
   frontendOpenFile: (a) => a.frontendOpenFile("canvas/files/a.png"),
   frontendLinkPreview: (a) =>
      a.frontendLinkPreview("https://example.test/", { imageDir: "canvas/files" }),
   authenticate: (a) => a.authenticate("m"),
   openAuthTerminal: (a) => a.openAuthTerminal("m"),
   authInTerminal: (a) => a.authInTerminal("m", "t"),
   terminalList: (a) => a.terminalList(),
   terminalOpen: (a) => a.terminalOpen(),
   terminalClose: (a) => a.terminalClose(2),
   terminalInput: (a) => a.terminalInput(2, "ls"),
   terminalResize: (a) => a.terminalResize(2, 80, 24),
   terminalAck: (a) => a.terminalAck(2, 10),
   terminalKill: (a) => a.terminalKill(2),
   listApps: (a) => a.listApps(),
   appStart: (a) => a.appStart("todo"),
   appStop: (a) => a.appStop("todo"),
   appRestart: (a) => a.appRestart("todo"),
   appRemove: (a) => a.appRemove("todo"),
   appLogRead: (a) => a.appLogRead("todo", 3),
   shareArtifact: (a) => a.shareArtifact("i"),
   shareMarkdown: (a) => a.shareMarkdown("# m"),
   attachShared: (a) => a.attachShared("a"),
   detachShared: (a) => a.detachShared("a"),
   renameShared: (a) => a.renameShared("a", "T", "star"),
   editPanel: (a) => a.editPanel("i", "T", "star"),
   deletePanel: (a) => a.deletePanel("i"),
   listShared: (a) => a.listShared(),
   readShared: (a) => a.readShared("a"),
   patchArtifactState: (a) => a.patchArtifactState("a", []),
   addComment: (a) => a.addComment({ path: "f", line: 1, side: null, code: "c", text: "t" }),
   editComment: (a) => a.editComment("c1", "t"),
   deleteComment: (a) => a.deleteComment("c1"),
   resolveComment: (a) => a.resolveComment("c1"),
   listTasks: (a) => a.listTasks(),
   readTask: (a) => a.readTask("t1"),
   createTask: (a) => a.createTask({ title: "T" }),
   updateTask: (a) => a.updateTask("t1", { status: "done" }),
   moveTask: (a) => a.moveTask("t1", null),
   deleteTask: (a) => a.deleteTask("t1"),
   addTaskAssets: (a) => a.addTaskAssets("t1", []),
   removeTaskAsset: (a) => a.removeTaskAsset("t1", "a.txt"),
   readTaskAsset: (a) => a.readTaskAsset("t1", "a.txt"),
   readNote: (a) => a.readNote(),
   writeNote: (a) => a.writeNote("# n", "h"),
   addNoteImages: (a) => a.addNoteImages([]),
   removeNoteImage: (a) => a.removeNoteImage("/s/attachments/note/a.png"),
   voiceStop: (a) => a.voiceStop("rec_1"),
   voiceCancel: (a) => a.voiceCancel("rec_1"),
   voiceDiscard: (a) => a.voiceDiscard("rec_1"),
};

describe("createSessionApi wire shape", () => {
   it("sends these Commands", async () => {
      const wire: Record<string, Command[]> = {};
      for (const [name, call] of Object.entries(calls)) {
         const { sent, transport } = recorder();
         await call(createSessionApi(transport, "s1"));
         wire[name] = sent;
      }
      expect(wire).toMatchSnapshot();
   });

   it("keeps the optional arguments' defaults on the wire", async () => {
      const { sent, transport } = recorder();
      const api = createSessionApi(transport, "s1");
      await api.prompt("x", undefined, "t9");
      await api.delete(true);
      await api.gitDiff("a", "b");
      await api.readSessionFile("p", 2, 5);
      await api.listShared("q");
      expect(sent).toEqual([
         { type: "Prompt", session_id: "s1", thread_id: "t9", text: "x", attachments: [] },
         { type: "DeleteSession", session_id: "s1", force: true },
         { type: "GitDiff", session_id: "s1", from: "a", to: "b" },
         { type: "ReadSessionFile", session_id: "s1", path: "p", start: 2, end: 5 },
         { type: "ListSharedArtifacts", query: "q" },
      ]);
   });
});

describe("HarnessClient wire shape", () => {
   it("sends these Commands", async () => {
      const { sent, transport } = recorder((cmd) => {
         const r = replies[cmd.type];
         if (r) return r;
         const byType: Partial<Record<Command["type"], CommandResult>> = {
            ListAgents: { type: "Agents", agents: [] },
            ListRegistry: { type: "Registry", agents: [] },
            ListFrontends: { type: "Frontends", frontends: [] },
            ListMcpServers: { type: "McpServers", servers: [] },
            ListPermissionRules: { type: "PermissionRules", rules: [] },
            GetAppSetting: { type: "Json", value: null },
            GithubStatus: { type: "GithubStatus", login: null },
            LinearSetKey: { type: "LinearStatus", status: linearStatus },
            LinearClearKey: { type: "LinearStatus", status: linearStatus },
            GetEditor: { type: "Editor", editor: null },
            CreateSession: { type: "SessionCreated", session_id: "n1" },
            CreateQuickSession: { type: "SessionCreated", session_id: "n2" },
            RenameSharedArtifact: { type: "SharedArtifactInfo", meta },
         };
         return byType[cmd.type] ?? { type: "Ok" };
      });
      const c = new HarnessClient(transport);
      await c.listSessions();
      await c.listAgents();
      await c.listRegistry();
      await c.listFrontends();
      await c.listMcpServers();
      await c.listPermissionRules();
      await c.getAppSetting("appearance");
      await c.getEditor();
      await c.listSharedArtifacts("q");
      await c.createSession({ folder: "/f", agentId: "a", frontendId: "f" });
      await c.createQuickSession({ agentId: "a", frontendId: "f" });
      await c.renameSharedArtifact("a", "T", "star");
      await c.setAppSetting("appearance", undefined);
      await c.setWorktreeDir(null);
      await c.setBranchPrefix(null);
      await c.setEditor(null);
      await c.openInEditor("s1");
      await c.removeAgent("a");
      await c.archiveSession("s1");
      await c.unarchiveSession("s1");
      await c.deleteSession("s1");
      await c.discardEmptySession("s1");
      await c.updateBranch("/f", "main");
      await c.patchArtifactState("a", []);
      await c.openSharedInEditor("a");
      await c.deleteSharedArtifact("a");
      await c.removeMcpServer("m");
      await c.removePermissionRule("r");
      await c.listTasks();
      await c.createTask({ title: "T", parentId: "t1", due: "2026-12-01" });
      await c.updateTask("t1", { body: "b" }, 5);
      await c.moveTask("t2", "t1", "t3");
      await c.deleteTask("t1");
      await c.createTask({ title: "L", props: { team: "HAR" } });
      await c.linearStatus();
      await c.linearSetKey("k");
      await c.linearClearKey();
      await c.lookupIssues(["HAR-1"]);
      await c.searchIssues();
      await c.githubStatus();
      await c.getLinearSettings();
      await c.setLinearSettings({ prefixes: ["HAR"] });
      expect(sent).toMatchSnapshot();
   });
});

describe("voice", () => {
   it("sends the recordings with the prompt and passes the rest through", async () => {
      const { sent, transport } = recorder();
      const started: string[] = [];
      const audio: [string, number, number][] = [];
      transport.voiceStart = async (sid, opts) => {
         started.push(`${sid}:${opts.surface}`);
         return "rec_1";
      };
      transport.voiceAudio = async (id, first, pcm) => {
         audio.push([id, first, pcm.length]);
      };
      const api = createSessionApi(transport, "s1");
      expect(await api.voiceStart({ surface: "canvas" }, () => {})).toBe("rec_1");
      await api.voiceAudio("rec_1", 1600, new Uint8Array(4));
      const r = await api.voiceStop("rec_1", [], { method: "perf-fallback" });
      await api.prompt(r.text, [], null, [], ["rec_1"]);
      expect(started).toEqual(["s1:canvas"]);
      expect(audio).toEqual([["rec_1", 1600, 4]]);
      expect(sent).toEqual([
         {
            type: "VoiceStop",
            session_id: "s1",
            recording_id: "rec_1",
            actions: [],
            clock: { method: "perf-fallback" },
         },
         {
            type: "Prompt",
            session_id: "s1",
            thread_id: null,
            text: "make it bigger",
            attachments: [],
            voice_recording_ids: ["rec_1"],
         },
      ]);
      const c = new HarnessClient(transport);
      expect((await c.getVoiceStatus()).state).toEqual({ type: "Ready" });
   });

   it("fails clearly where the transport has no voice input", async () => {
      const api = createSessionApi(recorder().transport, "s1");
      await expect(api.voiceStart({ surface: "chat" }, () => {})).rejects.toMatchObject({
         code: "unavailable",
      });
   });
});

describe("search", () => {
   const hits: SearchHit[] = [
      {
         kind: "agent_message",
         session_id: "s1",
         thread_id: "t1",
         seq: 12,
         path: null,
         live: null,
         title: "Port mapping",
         snippet: "binds to port 8787",
         title_ranges: [],
         snippet_ranges: [[9, 13]],
         ts_ms: 1,
         match: "body",
         more_in_session: 2,
      },
   ];
   const results: CommandResult = {
      type: "SearchResults",
      hits,
      counts: [{ kind: "agent_message", count: 3 }],
      index: { type: "Indexing", done: 1, total: 4 },
   };

   it("sends Search with defaults and returns hits, counts and index state", async () => {
      const { transport, sent } = recorder(() => results);
      const c = new HarnessClient(transport);
      const r = await c.search({ query: "port" });
      expect(sent).toEqual([
         { type: "Search", query: "port", scopes: [], filters: {}, limit: null },
      ]);
      expect(r).toEqual({
         hits,
         counts: [{ kind: "agent_message", count: 3 }],
         index: { type: "Indexing", done: 1, total: 4 },
      });
   });

   it("passes scopes, filters and limit through", async () => {
      const { transport, sent } = recorder(() => results);
      await new HarnessClient(transport).search({
         query: '"port mapping" app',
         scopes: ["messages", "live"],
         filters: { session_id: "s1", include_archived: true },
         limit: 5,
      });
      expect(sent[0]).toEqual({
         type: "Search",
         query: '"port mapping" app',
         scopes: ["messages", "live"],
         filters: { session_id: "s1", include_archived: true },
         limit: 5,
      });
   });

   it("sends `semantic` when given and returns the semantic state", async () => {
      const { transport, sent } = recorder(() => ({ ...results, semantic: { type: "Ready" } }));
      const r = await new HarnessClient(transport).search({ query: "port", semantic: true });
      expect(sent[0]).toMatchObject({ type: "Search", semantic: true });
      expect(r.semantic).toEqual({ type: "Ready" });
   });

   it("rebuilds the index", async () => {
      const { transport, sent } = recorder();
      await new HarnessClient(transport).rebuildSearchIndex();
      expect(sent).toEqual([{ type: "RebuildSearchIndex" }]);
   });
});

describe("Agent update Commands", () => {
   it("send these Commands and return the updates", async () => {
      const updates = {
         prefs: {},
         checked_ms: null,
         checking: false,
         error: null,
         updates: [],
         skipped: {},
      };
      const { sent, transport } = recorder(() => ({ type: "AgentUpdates", updates }));
      const c = new HarnessClient(transport);
      expect(await c.getAgentUpdates()).toBe(updates);
      await c.checkAgentUpdates();
      await c.updateAgents(["a", "b"]);
      await c.updateAgents(["a"], true);
      await c.dismissAgentUpdates(["a"]);
      await c.skipAgentVersion("a", "2.0.0", true);
      await c.setAgentUpdatePrefs({ notify: "badge" });
      expect(sent).toEqual([
         { type: "GetAgentUpdates" },
         { type: "CheckAgentUpdates" },
         { type: "UpdateAgents", agent_ids: ["a", "b"], now: false },
         { type: "UpdateAgents", agent_ids: ["a"], now: true },
         { type: "DismissAgentUpdates", agent_ids: ["a"] },
         { type: "SkipAgentVersion", agent_id: "a", version: "2.0.0", skip: true },
         { type: "SetAgentUpdatePrefs", prefs: { notify: "badge" } },
      ]);
   });
});

describe("folderGit wire shape", () => {
   it("sends the Folder Commands with the Session's defaults", async () => {
      const { sent, transport } = recorder((cmd) => {
         const byType: Partial<Record<Command["type"], CommandResult>> = {
            FolderGitDiff: replies.GitDiff,
            FolderGitLog: replies.GitLog,
            FolderGitShowFile: replies.GitShowFile,
         };
         return byType[cmd.type] ?? { type: "Ok" };
      });
      const git = folderGit(transport, "/repo");
      expect(await git.gitDiff()).toEqual({ from: "a", to: "b", files: [], patch: "" });
      await git.gitDiff("HEAD", "x");
      expect(await git.gitLog()).toEqual([]);
      expect(await git.gitShowFile("abc", "a.ts")).toBe("x");
      expect(sent).toEqual([
         { type: "FolderGitDiff", folder: "/repo", from: null, to: null },
         { type: "FolderGitDiff", folder: "/repo", from: "HEAD", to: "x" },
         { type: "FolderGitLog", folder: "/repo" },
         { type: "FolderGitShowFile", folder: "/repo", rev: "abc", path: "a.ts" },
      ]);
   });
});

/** A result of another type than the Command's is a bug: every method rejects with `internal`, none returns an empty value. */
describe("unexpected results", () => {
   const { transport } = recorder(() => ({ type: "Committed", commit: "x" }));
   const c = new HarnessClient(transport);
   const api = createSessionApi(transport, "s1");
   const calls: [string, () => Promise<unknown>][] = [
      ["listSessions", () => c.listSessions()],
      ["listAgents", () => c.listAgents()],
      ["listRegistry", () => c.listRegistry()],
      ["listFrontends", () => c.listFrontends()],
      ["listMcpServers", () => c.listMcpServers()],
      ["listPermissionRules", () => c.listPermissionRules()],
      ["listSharedArtifacts", () => c.listSharedArtifacts()],
      ["getAppSetting", () => c.getAppSetting("appearance")],
      ["getAgentUpdates", () => c.getAgentUpdates()],
      ["getEditor", () => c.getEditor()],
      ["listBranches", () => c.listBranches("/f")],
      ["getWorktreeDir", () => c.getWorktreeDir()],
      ["getBranchPrefix", () => c.getBranchPrefix()],
      ["transcriptSize", () => c.transcriptSize("s1")],
      ["search", () => c.search({ query: "port" })],
      ["workspace", () => api.workspace()],
      ["session getEditor", () => api.getEditor()],
      ["listShared", () => api.listShared()],
      ["gitLog", () => api.gitLog()],
      ["folder gitLog", () => folderGit(transport, "/f").gitLog()],
   ];
   it.each(calls)("%s", async (_name, call) => {
      const err = await call().then(
         () => null,
         (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(CommandError);
      expect(err).toMatchObject({
         code: "internal",
         message: expect.stringContaining("unexpected result"),
      });
   });
});
