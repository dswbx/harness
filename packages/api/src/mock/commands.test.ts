import { describe, expect, it } from "vitest";
import type { Command } from "../generated";
import { MockTransport } from "./mock";

const S = "mock-s1";
const ART = "release-checklist-3f9a1c";
const repo = { owner: "dswbx", name: "harness" };

/** A minimal valid instance of every Command. A new Command fails the typecheck until it has a row. */
const table: Record<Command["type"], () => Command> = {
   TakeNotices: () => ({ type: "TakeNotices" }),
   ListAgents: () => ({ type: "ListAgents" }),
   ListRegistry: () => ({ type: "ListRegistry" }),
   InstallAgent: () => ({ type: "InstallAgent", registry_id: "claude-acp" }),
   RollbackAgent: () => ({ type: "RollbackAgent", agent_id: "claude-acp" }),
   HoldAgentVersion: () => ({ type: "HoldAgentVersion", agent_id: "claude-acp", hold: true }),
   GetAgentUpdates: () => ({ type: "GetAgentUpdates" }),
   CheckAgentUpdates: () => ({ type: "CheckAgentUpdates" }),
   UpdateAgents: () => ({ type: "UpdateAgents", agent_ids: ["claude-acp"], now: true }),
   DismissAgentUpdates: () => ({ type: "DismissAgentUpdates", agent_ids: ["claude-acp"] }),
   SkipAgentVersion: () => ({
      type: "SkipAgentVersion",
      agent_id: "claude-acp",
      version: "1.2.0",
      skip: true,
   }),
   SetAgentUpdatePrefs: () => ({ type: "SetAgentUpdatePrefs", prefs: { check_every: "daily" } }),
   GetAgentSettings: () => ({ type: "GetAgentSettings", agent_id: "claude-acp" }),
   SetAgentOptions: () => ({
      type: "SetAgentOptions",
      agent_id: "claude-acp",
      values: { agent_teams: "1" },
   }),
   SetAgentEnv: () => ({
      type: "SetAgentEnv",
      agent_id: "claude-acp",
      env: [{ name: "TOKEN", value: "", secret: true, account: null }],
      secrets: { "*/TOKEN": "s" },
   }),
   ListAgentProcesses: () => ({ type: "ListAgentProcesses", agent_id: null }),
   RestartAgentProcesses: () => ({ type: "RestartAgentProcesses", session_ids: [S] }),
   ListAgentAccounts: () => ({ type: "ListAgentAccounts" }),
   SaveAgentAccount: () => ({
      type: "SaveAgentAccount",
      agent_id: "claude-acp",
      account: { id: "", name: "Work", home: { type: "managed" } },
   }),
   RemoveAgentAccount: () => ({
      type: "RemoveAgentAccount",
      agent_id: "claude-acp",
      account_id: "work",
   }),
   SetDefaultAgentAccount: () => ({
      type: "SetDefaultAgentAccount",
      agent_id: "claude-acp",
      account_id: "default",
   }),
   SetAccountRules: () => ({
      type: "SetAccountRules",
      agent_id: "claude-acp",
      rules: [{ glob: "~/work/**", account_id: "default" }],
   }),
   ResolveAgentAccount: () => ({
      type: "ResolveAgentAccount",
      agent_id: "claude-acp",
      folder: "/Users/me/work/x",
   }),
   AddCustomAgent: () => ({ type: "AddCustomAgent", name: "Mine", command: "x" }),
   RemoveAgent: () => ({ type: "RemoveAgent", agent_id: "claude-acp" }),
   Authenticate: () => ({ type: "Authenticate", session_id: S, method_id: "m" }),
   OpenAuthTerminal: () => ({ type: "OpenAuthTerminal", session_id: S, method_id: "m" }),
   AuthInTerminal: () => ({ type: "AuthInTerminal", session_id: S, method_id: "m" }),
   ListFrontends: () => ({ type: "ListFrontends" }),
   ListSessions: () => ({ type: "ListSessions" }),
   CreateSession: () => ({
      type: "CreateSession",
      folder: "/tmp/x",
      agent_id: "codex",
      frontend_id: "chat",
      title: null,
   }),
   CreateQuickSession: () => ({
      type: "CreateQuickSession",
      agent_id: "codex",
      frontend_id: "chat",
      title: null,
   }),
   ListMcpServers: () => ({ type: "ListMcpServers" }),
   SaveMcpServer: () => ({
      type: "SaveMcpServer",
      server: { name: "s", transport: { type: "stdio", command: "x" } },
   }),
   RemoveMcpServer: () => ({ type: "RemoveMcpServer", server_id: "s" }),
   FrontendRead: () => ({ type: "FrontendRead", session_id: S, path: "a.txt" }),
   PanelSourceRead: () => ({ type: "PanelSourceRead", session_id: S, name: "n" }),
   PanelSourceWrite: () => ({
      type: "PanelSourceWrite",
      session_id: S,
      name: "n.md",
      content: "x",
   }),
   OpenPanelSource: () => ({ type: "OpenPanelSource", session_id: S, name: "n.md" }),
   GetAppSetting: () => ({ type: "GetAppSetting", key: "appearance" }),
   SetAppSetting: () => ({ type: "SetAppSetting", key: "appearance", value: {} }),
   ClaimFrontendRequest: () => ({ type: "ClaimFrontendRequest", session_id: S, request_id: "r" }),
   AnswerFrontendRequest: () => ({
      type: "AnswerFrontendRequest",
      session_id: S,
      request_id: "r",
      answer: { text: "ok" },
   }),
   FetchJson: () => ({ type: "FetchJson", url: "https://example.com/a.json" }),
   GetWorktreeDir: () => ({ type: "GetWorktreeDir" }),
   SetWorktreeDir: () => ({ type: "SetWorktreeDir", dir: null }),
   GetBranchPrefix: () => ({ type: "GetBranchPrefix" }),
   SetBranchPrefix: () => ({ type: "SetBranchPrefix", prefix: null }),
   GetEditor: () => ({ type: "GetEditor" }),
   SetEditor: () => ({ type: "SetEditor", editor: { type: "zed" } }),
   ListInstructions: () => ({ type: "ListInstructions" }),
   GetInstructions: () => ({ type: "GetInstructions", scope: { type: "global" } }),
   SetInstructions: () => ({
      type: "SetInstructions",
      scope: { type: "repo", path: "/Users/me/demo" },
      text: "Use tabs.",
   }),
   MoveInstructions: () => ({
      type: "MoveInstructions",
      from: "/Users/me/old-site",
      to: "/Users/me/new-site",
   }),
   OpenInEditor: () => ({ type: "OpenInEditor", session_id: S }),
   ExportPlan: () => ({ type: "ExportPlan", session_id: S, name: "plan", markdown: "# p" }),
   ListSessionFiles: () => ({ type: "ListSessionFiles", session_id: S }),
   ReadSessionFile: () => ({ type: "ReadSessionFile", session_id: S, path: "a.ts" }),
   ApproveSessionFile: () => ({ type: "ApproveSessionFile", session_id: S, path: "~/.aws/config" }),
   RevokeSessionFile: () => ({ type: "RevokeSessionFile", session_id: S, path: "~/.aws/config" }),
   GetState: () => ({ type: "GetState", session_id: S }),
   PatchState: () => ({ type: "PatchState", session_id: S, ops: [] }),
   ReportFrontendError: () => ({
      type: "ReportFrontendError",
      session_id: S,
      tool: "t",
      item: "i",
      message: "m",
   }),
   FrontendReadImage: () => ({ type: "FrontendReadImage", session_id: S, path: "a.png" }),
   EditPanel: () => ({ type: "EditPanel", session_id: S, item_id: "i", title: "T", icon: null }),
   DeletePanel: () => ({ type: "DeletePanel", session_id: S, item_id: "i" }),
   FrontendWrite: () => ({ type: "FrontendWrite", session_id: S, path: "a.txt", content: "x" }),
   FrontendList: () => ({ type: "FrontendList", session_id: S }),
   FrontendAddFiles: () => ({
      type: "FrontendAddFiles",
      session_id: S,
      dir: "canvas/files",
      files: [{ type: "data", name: "a.png", mime: "image/png", data: "eA==" }],
   }),
   FrontendAddSourceFiles: () => ({
      type: "FrontendAddSourceFiles",
      session_id: S,
      dir: "canvas/files",
      sources: ["docs/a.png"],
   }),
   FrontendCopyFiles: () => ({
      type: "FrontendCopyFiles",
      session_id: S,
      dir: "canvas/files",
      from_session_id: S,
      paths: ["canvas/files/a.png"],
   }),
   FrontendOpenFile: () => ({
      type: "FrontendOpenFile",
      session_id: S,
      path: "canvas/files/a.png",
   }),
   FrontendLinkPreview: () => ({
      type: "FrontendLinkPreview",
      session_id: S,
      url: "https://example.test/post",
   }),
   ListBranches: () => ({ type: "ListBranches", folder: "/tmp/x" }),
   FolderGitDiff: () => ({ type: "FolderGitDiff", folder: "/tmp/x", from: null, to: null }),
   FolderGitLog: () => ({ type: "FolderGitLog", folder: "/tmp/x" }),
   FolderGitShowFile: () => ({
      type: "FolderGitShowFile",
      folder: "/tmp/x",
      rev: "HEAD",
      path: "a.ts",
   }),
   ListPullRequests: () => ({ type: "ListPullRequests", folder: "/tmp/x" }),
   UpdateBranch: () => ({ type: "UpdateBranch", folder: "/tmp/x", branch: "main" }),
   MarkSessionSeen: () => ({ type: "MarkSessionSeen", session_id: S }),
   ResetSessionTitle: () => ({ type: "ResetSessionTitle", session_id: S }),
   SetSessionTitle: () => ({ type: "SetSessionTitle", session_id: S, title: "T" }),
   ArchiveSession: () => ({ type: "ArchiveSession", session_id: S }),
   UnarchiveSession: () => ({ type: "UnarchiveSession", session_id: S }),
   DeleteSession: () => ({ type: "DeleteSession", session_id: S }),
   DiscardEmptySession: () => ({ type: "DiscardEmptySession", session_id: S }),
   GitStatus: () => ({ type: "GitStatus", session_id: S }),
   GitDiff: () => ({ type: "GitDiff", session_id: S, from: null, to: null }),
   GitLog: () => ({ type: "GitLog", session_id: S }),
   GitShowFile: () => ({ type: "GitShowFile", session_id: S, rev: "HEAD", path: "a.ts" }),
   GitCommit: () => ({ type: "GitCommit", session_id: S, message: "m" }),
   GitPush: () => ({ type: "GitPush", session_id: S }),
   PrContext: () => ({ type: "PrContext", session_id: S }),
   LookupPrs: () => ({ type: "LookupPrs", session_id: S, refs: [{ repo, number: 1 }] }),
   SearchPrs: () => ({ type: "SearchPrs", session_id: S, repo, query: null }),
   PrDetails: () => ({ type: "PrDetails", session_id: S, key: { repo, number: 24 } }),
   BranchPr: () => ({ type: "BranchPr", session_id: S }),
   LinearStatus: () => ({ type: "LinearStatus" }),
   LinearSetKey: () => ({ type: "LinearSetKey", key: "lin_api_test" }),
   LinearClearKey: () => ({ type: "LinearClearKey" }),
   LookupIssues: () => ({ type: "LookupIssues", keys: ["HAR-1"] }),
   SearchIssues: () => ({ type: "SearchIssues" }),
   GithubStatus: () => ({ type: "GithubStatus" }),
   ListTerminals: () => ({ type: "ListTerminals", session_id: S }),
   TerminalOpen: () => ({ type: "TerminalOpen", session_id: S }),
   TerminalClose: () => ({ type: "TerminalClose", session_id: S, terminal_id: 1 }),
   TerminalInput: () => ({ type: "TerminalInput", session_id: S, terminal_id: 1, data: "ls" }),
   TerminalResize: () => ({
      type: "TerminalResize",
      session_id: S,
      terminal_id: 1,
      cols: 80,
      rows: 24,
   }),
   TerminalAck: () => ({ type: "TerminalAck", session_id: S, terminal_id: 1, bytes: 10 }),
   TerminalKill: () => ({ type: "TerminalKill", session_id: S, terminal_id: 1 }),
   ListApps: () => ({ type: "ListApps", session_id: S }),
   AppStart: () => ({ type: "AppStart", session_id: S, app_id: "todo" }),
   AppStop: () => ({ type: "AppStop", session_id: S, app_id: "todo" }),
   AppRestart: () => ({ type: "AppRestart", session_id: S, app_id: "todo" }),
   AppRemove: () => ({ type: "AppRemove", session_id: S, app_id: "todo" }),
   AppLogRead: () => ({ type: "AppLogRead", session_id: S, app_id: "todo", from: 0 }),
   Prompt: () => ({ type: "Prompt", session_id: S, thread_id: null, text: "hi" }),
   Cancel: () => ({ type: "Cancel", session_id: S, thread_id: null }),
   WarmUp: () => ({ type: "WarmUp", session_id: S }),
   ContinueWithSummary: () => ({
      type: "ContinueWithSummary",
      session_id: S,
      thread_id: null,
      text: null,
   }),
   StartSideThread: () => ({ type: "StartSideThread", session_id: S }),
   ResolveSideThread: () => ({
      type: "ResolveSideThread",
      session_id: S,
      thread_id: "side-1",
      resolved: true,
   }),
   ResolvePermission: () => ({
      type: "ResolvePermission",
      session_id: S,
      request_id: "r",
      option_id: null,
   }),
   ListPermissionRules: () => ({ type: "ListPermissionRules" }),
   AddPermissionRule: () => ({
      type: "AddPermissionRule",
      rule: { scope: { type: "global" }, tool_kind: null, pattern: null, decision: "allow" },
   }),
   RemovePermissionRule: () => ({ type: "RemovePermissionRule", rule_id: "r" }),
   SetConfigOption: () => ({
      type: "SetConfigOption",
      session_id: S,
      thread_id: null,
      config_id: "model",
      value: "x",
   }),
   SetMode: () => ({ type: "SetMode", session_id: S, thread_id: null, mode_id: "auto" }),
   ReadAttachment: () => ({ type: "ReadAttachment", session_id: S, path: "/mock/a" }),
   ReadImageFile: () => ({ type: "ReadImageFile", path: "/tmp/a.png" }),
   ListSharedArtifacts: () => ({ type: "ListSharedArtifacts" }),
   SharedArtifactRead: () => ({ type: "SharedArtifactRead", id: ART }),
   ShareArtifact: () => ({ type: "ShareArtifact", session_id: S, item_id: "i" }),
   ShareMarkdown: () => ({ type: "ShareMarkdown", session_id: S, markdown: "# m" }),
   AttachSharedArtifact: () => ({ type: "AttachSharedArtifact", session_id: S, id: ART }),
   DetachSharedArtifact: () => ({ type: "DetachSharedArtifact", session_id: S, id: ART }),
   RenameSharedArtifact: () => ({
      type: "RenameSharedArtifact",
      id: ART,
      title: "New",
      icon: "star",
   }),
   DeleteSharedArtifact: () => ({ type: "DeleteSharedArtifact", id: ART }),
   OpenSharedInEditor: () => ({ type: "OpenSharedInEditor", id: ART }),
   AddComment: () => ({
      type: "AddComment",
      session_id: S,
      path: "a.ts",
      line: 1,
      side: null,
      code: "c",
      text: "t",
   }),
   EditComment: () => ({ type: "EditComment", session_id: S, id: "c1", text: "t" }),
   DeleteComment: () => ({ type: "DeleteComment", session_id: S, id: "c1" }),
   ResolveComment: () => ({ type: "ResolveComment", session_id: S, id: "c1" }),
   PatchArtifactState: () => ({ type: "PatchArtifactState", id: ART, ops: [] }),
   ListTasks: () => ({ type: "ListTasks" }),
   ReadTask: () => ({ type: "ReadTask", id: "t1" }),
   CreateTask: () => ({ type: "CreateTask", title: "New", session_id: S }),
   UpdateTask: () => ({ type: "UpdateTask", id: "t1", patch: { status: "done" } }),
   MoveTask: () => ({ type: "MoveTask", id: "t8", parent_id: "t1" }),
   DeleteTask: () => ({ type: "DeleteTask", id: "t5" }),
   AddTaskAssets: () => ({
      type: "AddTaskAssets",
      id: "t1",
      files: [{ type: "data", name: "a.txt", mime: "text/plain", data: "eA==" }],
   }),
   RemoveTaskAsset: () => ({ type: "RemoveTaskAsset", id: "t1", name: "a.txt" }),
   ReadTaskAsset: () => ({ type: "ReadTaskAsset", id: "t1", name: "a.txt" }),
   ReadTranscriptSize: () => ({ type: "ReadTranscriptSize", session_id: S }),
   ReadNote: () => ({ type: "ReadNote", session_id: S }),
   WriteNote: () => ({ type: "WriteNote", session_id: S, content: "# Note" }),
   AddNoteImages: () => ({
      type: "AddNoteImages",
      session_id: S,
      files: [{ type: "data", name: "a.png", mime: "image/png", data: "eA==" }],
   }),
   RemoveNoteImage: () => ({
      type: "RemoveNoteImage",
      session_id: S,
      path: "/mock/sessions/s1/attachments/note/a.png",
   }),
   Search: () => ({ type: "Search", query: "port" }),
   RebuildSearchIndex: () => ({ type: "RebuildSearchIndex" }),
   RemoveSemanticDownloads: () => ({ type: "RemoveSemanticDownloads" }),
   VoiceStop: () => ({ type: "VoiceStop", session_id: S, recording_id: "rec_mock1" }),
   VoiceCancel: () => ({ type: "VoiceCancel", session_id: S, recording_id: "rec_mock1" }),
   VoiceDiscard: () => ({ type: "VoiceDiscard", session_id: S, recording_id: "rec_mock1" }),
   GetVoiceStatus: () => ({ type: "GetVoiceStatus" }),
   RemoveVoiceDownloads: () => ({ type: "RemoveVoiceDownloads" }),
};

describe("MockTransport handles every Command", () => {
   it.each(Object.keys(table) as Command["type"][])(
      "%s",
      async (type) => {
         const mock = new MockTransport([], [{ id: "chat", name: "Chat", version: "1" }]);
         const err = await mock.execute(table[type]()).then(
            () => null,
            (e: Error) => e,
         );
         expect(err?.message ?? "").not.toContain("does not handle");
      },
      10_000,
   );
});

describe("mock added files", () => {
   const addTo = (
      mock: MockTransport,
      dir: string,
      ...files: { name: string; mime: string; data: string }[]
   ) =>
      mock.execute({
         type: "FrontendAddFiles",
         session_id: S,
         dir,
         files: files.map((f) => ({ type: "data" as const, ...f })),
      });
   const add = (mock: MockTransport, ...files: { name: string; mime: string; data: string }[]) =>
      addTo(mock, "canvas/files", ...files);

   it("copies with a suffix on a clash, reads images back and opens only its files", async () => {
      const mock = new MockTransport([], [{ id: "chat", name: "Chat", version: "1" }]);
      const r = await add(
         mock,
         { name: "shot.png", mime: "image/png", data: "eA==" },
         { name: "shot.png", mime: "image/png", data: "eQ==" },
         { name: "Notes 1.md", mime: "", data: "eA==" },
      );
      expect(
         r.type === "AddedFiles" && r.files.map((f) => [f.path, f.name, f.mime, f.size]),
      ).toEqual([
         ["canvas/files/shot.png", "shot.png", "image/png", 1],
         ["canvas/files/shot-2.png", "shot.png", "image/png", 1],
         ["canvas/files/Notes_1.md", "Notes 1.md", "text/markdown", 1],
      ]);
      const img = await mock.execute({
         type: "FrontendReadImage",
         session_id: S,
         path: "canvas/files/shot-2.png",
      });
      expect(img).toEqual({ type: "Attachment", mime: "image/png", data: "eQ==" });
      await mock.execute({
         type: "FrontendOpenFile",
         session_id: S,
         path: "canvas/files/Notes_1.md",
      });
      expect(mock.openedFiles).toEqual([`${S}/canvas/files/Notes_1.md`]);
      await expect(
         mock.execute({ type: "FrontendOpenFile", session_id: S, path: "canvas.json" }),
      ).rejects.toThrow("not a file the Frontend added");
      await expect(
         mock.execute({ type: "FrontendOpenFile", session_id: S, path: "../session.json" }),
      ).rejects.toMatchObject({ code: "policy_denied" });
   });

   it("adds to the folder the Frontend names, never to the core's", async () => {
      const mock = new MockTransport([], [{ id: "chat", name: "Chat", version: "1" }]);
      const r = await addTo(mock, "/notes/img/", {
         name: "a.png",
         mime: "image/png",
         data: "eA==",
      });
      expect(r.type === "AddedFiles" && r.files[0]?.path).toBe("notes/img/a.png");
      for (const bad of ["", "tools", "files/x", "../x", "a/./b"])
         await expect(
            addTo(mock, bad, { name: "a.png", mime: "image/png", data: "eA==" }),
         ).rejects.toMatchObject({ code: "invalid" });
   });

   it("refuses all files when one is too large", async () => {
      const mock = new MockTransport([], [{ id: "chat", name: "Chat", version: "1" }]);
      const big = "A".repeat(Math.ceil((20 * 1024 * 1024 + 3) / 3) * 4);
      await expect(
         add(
            mock,
            { name: "a.txt", mime: "text/plain", data: "eA==" },
            { name: "b.png", mime: "image/png", data: big },
         ),
      ).rejects.toThrow("b.png is too large: images can be at most 20 MB");
      expect([...mock.addedFiles.keys()].filter((k) => k.startsWith(`${S}/`))).toEqual([]);
   });
});

describe("mock search", () => {
   const mock = () => new MockTransport([], [{ id: "chat", name: "Chat", version: "1" }]);
   const search = async (m: MockTransport, cmd: Partial<Extract<Command, { type: "Search" }>>) => {
      const r = await m.execute({ type: "Search", query: "", ...cmd });
      if (r.type !== "SearchResults") throw new Error(r.type);
      return r;
   };
   const slice = (text: string, [s, e]: [number, number]) => text.slice(s, e);

   it("finds the port example: a title, messages, a panel and a live Terminal line", async () => {
      const r = await search(mock(), { query: "port" });
      const kinds = new Set(r.hits.map((h) => h.kind));
      for (const k of ["session", "user_message", "agent_message", "panel", "terminal"] as const)
         expect(kinds, k).toContain(k);
      const title = r.hits.find((h) => h.kind === "session" && h.session_id === "mock-port-1")!;
      expect(title.match).toBe("title");
      expect(slice(title.title, title.title_ranges[0]!).toLowerCase()).toBe("port");
      const msg = r.hits.find((h) => h.kind === "agent_message")!;
      expect(msg.seq).toEqual(expect.any(Number));
      expect(msg.title).not.toBe("");
      expect(
         msg.snippet_ranges.every((rg) => slice(msg.snippet, rg).toLowerCase() === "port"),
      ).toBe(true);
      expect(r.counts.find((c) => c.kind === "agent_message")!.count).toBeGreaterThanOrEqual(2);
      expect(r.index).toEqual({ type: "Ready" });
   });

   it("needs every word, collapses per Session and kind, and expands with a session filter", async () => {
      const m = mock();
      const r = await search(m, { query: "eaddrinuse 5173", scopes: ["live"] });
      expect(r.hits).toHaveLength(1);
      const t = r.hits[0]!;
      expect(t.live).toEqual({ type: "Terminal", terminal_id: 1 });
      expect(t.snippet_ranges.map((rg) => slice(t.snippet, rg))).toEqual(["EADDRINUSE", "5173"]);
      const collapsed = await search(m, { query: "port", scopes: ["messages"] });
      const one = collapsed.hits.filter(
         (h) => h.session_id === "mock-port-1" && h.kind === "agent_message",
      );
      expect(one).toHaveLength(1);
      expect(one[0]!.more_in_session).toBeGreaterThan(0);
      const all = await search(m, {
         query: "port",
         scopes: ["messages"],
         filters: { session_id: "mock-port-1" },
      });
      expect(all.hits.filter((h) => h.kind === "agent_message").length).toBe(
         one[0]!.more_in_session + 1,
      );
   });

   it("hides archived Sessions unless asked, and answers Indexing once after a rebuild", async () => {
      const m = mock();
      m.session("mock-port-2").archived = true;
      expect((await search(m, { query: "vite" })).hits).toEqual([]);
      const r = await search(m, { query: "vite", filters: { include_archived: true } });
      expect(r.hits.length).toBeGreaterThan(0);
      await m.execute({ type: "RebuildSearchIndex" });
      expect((await search(m, { query: "vite" })).index).toEqual({
         type: "Indexing",
         done: 3,
         total: 8,
      });
      await search(m, { query: "vite" });
      expect((await search(m, { query: "vite" })).index).toEqual({ type: "Ready" });
      expect((await search(m, { query: "  " })).hits).toEqual([]);
   });
});
