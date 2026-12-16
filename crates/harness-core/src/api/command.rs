//! Commands into the Harness core.

use serde::{Deserialize, Serialize};
use specta::Type;

use super::*;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "type")]
pub enum Command {
    /// Settings files that did not load, once each: reset to defaults, the file kept. Call after
    /// subscribing to AppEvents and again on `NoticesChanged`.
    TakeNotices,
    ListAgents,
    /// ACP Registry entries, from the local cache unless `refresh`.
    ListRegistry {
        #[serde(default)]
        refresh: bool,
    },
    /// Installs (or updates) an Agent from the ACP Registry onto the managed toolchain. Slow:
    /// may download a runtime and the Agent's package.
    ///
    /// A binary without a sha256 in the registry is refused unless `allow_unverified`. An update
    /// is installed side by side and switched to only if the headless conformance check passes;
    /// the previous version is kept for `RollbackAgent`. A held Agent is not updated.
    InstallAgent {
        registry_id: String,
        #[serde(default)]
        allow_unverified: bool,
    },
    /// Switches an Agent back to its previous version (and holds it there).
    RollbackAgent {
        agent_id: String,
    },
    /// Holds an Agent at its current version (`hold`) or releases it.
    HoldAgentVersion {
        agent_id: String,
        hold: bool,
    },
    /// What is known about Agent updates (from the cached ACP Registry). Answers `AgentUpdates`.
    GetAgentUpdates,
    /// Refreshes the ACP Registry and compares it with the installed Agents now. Answers
    /// `AgentUpdates`; also emits `AgentUpdatesChanged`. Updates set to install on their own are queued.
    CheckAgentUpdates,
    /// Queues updates of these Agents to the registry's version, one at a time. Each waits while a
    /// Session of that Agent works, unless `now` (also for one already waiting). Held Agents are
    /// left out. Progress comes as `AgentUpdatesChanged`. Answers `AgentUpdates`.
    UpdateAgents {
        agent_ids: Vec<String>,
        #[serde(default)]
        now: bool,
    },
    /// "Later": no toast or dot for these Agents' current updates until a newer version. Answers `AgentUpdates`.
    DismissAgentUpdates {
        agent_ids: Vec<String>,
    },
    /// Skips a version of an Agent (never offered or installed on its own), or unskips it (`skip` false).
    /// Answers `AgentUpdates`.
    SkipAgentVersion {
        agent_id: String,
        version: String,
        skip: bool,
    },
    /// How often to check, how to announce and what installs on its own. Answers `AgentUpdates`.
    SetAgentUpdatePrefs {
        prefs: UpdatePrefs,
    },
    /// An Agent's option catalog, option values and env rows, and its running processes. Answers `AgentSettings`.
    GetAgentSettings {
        agent_id: String,
    },
    /// Sets catalog options of an Agent; `None` goes back to the Agent's default. New Agent processes
    /// use them; running ones keep their values until restarted. Answers `AgentSettings`.
    SetAgentOptions {
        agent_id: String,
        values: std::collections::BTreeMap<String, Option<String>>,
    },
    /// Replaces an Agent's env rows. `secrets` holds values of secret rows, keyed
    /// `"<account id or *>/<NAME>"`; they go to the Keychain, never to disk. A missing secret keeps the
    /// stored one. Names must be `[A-Za-z_][A-Za-z0-9_]*`; `PATH` is refused. Answers `AgentSettings`.
    SetAgentEnv {
        agent_id: String,
        env: Vec<EnvVar>,
        #[serde(default)]
        secrets: std::collections::BTreeMap<String, String>,
    },
    /// Running Agent processes, of one Agent or all. Answers `AgentProcesses`.
    ListAgentProcesses {
        #[serde(default)]
        agent_id: Option<String>,
    },
    /// Restarts the Agent processes of these Sessions that are idle, so the next prompt starts them
    /// with the current version and settings. Working ones are skipped. Answers `AgentsRestarted`.
    RestartAgentProcesses {
        session_ids: Vec<SessionId>,
    },
    /// Every installed Agent's accounts and Folder Rules. Answers `AgentAccounts`.
    ListAgentAccounts,
    /// Adds or changes an Agent Account. An empty id makes one from the name; `default` is the
    /// implicit account (it can be renamed). A folder equal to the Agent's own default is stored as
    /// `Inherit`. Answers `AgentAccounts`.
    SaveAgentAccount {
        agent_id: String,
        account: AgentAccount,
    },
    /// Removes an Agent Account, its Folder Rules and its env rows. Refused while unarchived
    /// Sessions use it. A managed folder stays on disk. Answers `AgentAccounts`.
    RemoveAgentAccount {
        agent_id: String,
        account_id: String,
    },
    /// The account picked when no Folder Rule matches. Answers `AgentAccounts`.
    SetDefaultAgentAccount {
        agent_id: String,
        account_id: String,
    },
    /// Replaces an Agent's Folder Rules (first match wins). Answers `AgentAccounts`.
    SetAccountRules {
        agent_id: String,
        rules: Vec<AccountRule>,
    },
    /// The account a new Session in `folder` gets: the first matching Folder Rule, else the
    /// default. Answers `Account`.
    ResolveAgentAccount {
        agent_id: String,
        #[serde(default)]
        folder: Option<String>,
    },
    AddCustomAgent {
        name: String,
        command: String,
        #[serde(default)]
        args: Vec<String>,
        #[serde(default)]
        env: std::collections::BTreeMap<String, String>,
    },
    /// Removes an installed or Custom Agent. Sessions using it keep their own copy of its launch
    /// spec until next started.
    RemoveAgent {
        agent_id: String,
    },
    /// Runs an Agent-handled auth method (ACP `authenticate`) on the Session's Agent.
    Authenticate {
        session_id: SessionId,
        method_id: String,
    },
    /// Opens Terminal.app running the Agent's terminal auth method (the fallback to `AuthInTerminal`).
    OpenAuthTerminal {
        session_id: SessionId,
        method_id: String,
    },
    /// Runs the Agent's terminal auth method in a new Terminal tab of the Session (ADR 0017).
    /// Answers `TerminalOpened`. When the login ends, `AuthFinished` is logged in `thread_id`; on
    /// success the Agent process was restarted first, so the next prompt uses the new sign-in.
    /// Closing or killing the tab cancels it.
    AuthInTerminal {
        session_id: SessionId,
        #[serde(default)]
        thread_id: Option<ThreadId>,
        method_id: String,
    },
    ListFrontends,
    ListSessions,
    CreateSession {
        /// Primary Workspace Folder (v1: exactly one).
        folder: String,
        agent_id: String,
        frontend_id: String,
        title: Option<String>,
        /// Branch to work on. With `worktree`, the base of the new Worktree's branch (started from its
        /// fetched origin copy when there is one); without, the folder is checked out to it
        /// (refused when the folder has changes).
        #[serde(default)]
        branch: Option<String>,
        /// Work in a new Worktree on its own branch (`BranchPrefix`).
        #[serde(default)]
        worktree: bool,
        /// Create this branch from `branch` (default: the current one) and work on it; with
        /// `worktree`, it becomes the Worktree's branch instead of a prefixed one (`BranchPrefix`).
        #[serde(default)]
        new_branch: Option<String>,
        /// Start from this pull request (needs `gh`), on the PR's head branch: in a new Worktree
        /// with `worktree`, else checked out in the folder (refused when it has changes).
        /// `branch` and `new_branch` are ignored.
        #[serde(default)]
        pr: Option<u32>,
        /// MCP Library servers (ids) to give the Agent, besides the Harness MCP.
        #[serde(default)]
        mcp_servers: Vec<String>,
        /// Start from this task: link the Session to it and seed its first prompt (ADR 0028).
        #[serde(default)]
        task: Option<TaskStart>,
        /// The Agent Account to run on; `None`: the first Folder Rule matching `folder`, else the
        /// Agent's default account.
        #[serde(default)]
        account_id: Option<String>,
    },
    /// Creates a Quick Session: a Session with no folder from the user. The core makes an empty
    /// folder for it in `<data_dir>/quick/<id>/`, because an Agent needs a folder to start.
    CreateQuickSession {
        agent_id: String,
        frontend_id: String,
        title: Option<String>,
        /// MCP Library servers (ids) to give the Agent, besides the Harness MCP.
        #[serde(default)]
        mcp_servers: Vec<String>,
        /// The Agent Account to run on; `None`: the quick default's account when it names this
        /// Agent (`quick_agent`), else the Agent's default account.
        #[serde(default)]
        account_id: Option<String>,
    },
    ListMcpServers,
    /// Adds or replaces an MCP Library server. `secrets` holds values for `secret_keys`; they go
    /// to the Keychain, never to disk. A missing secret keeps the stored one.
    SaveMcpServer {
        server: McpServerDef,
        #[serde(default)]
        secrets: std::collections::BTreeMap<String, String>,
    },
    RemoveMcpServer {
        server_id: String,
    },
    /// Reads a file of the Session's Frontend state (`frontend/` in the Session Directory) with its
    /// hash (sha256, hex; returns `FrontendFile`): `content` null and `hash` empty when the file
    /// does not exist. Pass `hash` back as `FrontendWrite::base_hash`. Starts the watch on
    /// `frontend/` that sends `FrontendFileChanged`.
    FrontendRead {
        session_id: SessionId,
        path: String,
    },
    /// Reads a file-backed panel's source (ADR 0023): `name` is relative to the Session's
    /// `panels/` folder and must stay inside it. Starts the watch that sends `PanelSourceChanged`.
    PanelSourceRead {
        session_id: SessionId,
        name: String,
    },
    /// Writes a file-backed panel's source as the user (a canvas note); returns its new hash
    /// (`FileHash`). `name` as for `PanelSourceRead`. Refused (`conflict`) when `base_hash` is set
    /// and the file's hash is no longer it (empty: the file must not exist); without it the write
    /// always wins.
    PanelSourceWrite {
        session_id: SessionId,
        name: String,
        content: String,
        #[serde(default)]
        base_hash: Option<String>,
    },
    /// An app setting (appearance, imported themes): JSON the app owns, null until saved.
    GetAppSetting {
        key: AppSettingKey,
    },
    /// Saves an app setting; null removes it.
    SetAppSetting {
        key: AppSettingKey,
        #[specta(type = Option<specta_typescript::Unknown>)]
        value: Option<Json>,
    },
    /// A window takes on a `FrontendRequest` AppEvent before it runs the Frontend's handler
    /// (returns `Claimed`): `claimed` is true for the first window only, and only that window
    /// answers. False for an unknown `request_id` (answered or timed out).
    ClaimFrontendRequest {
        session_id: SessionId,
        request_id: String,
    },
    /// Answers a `FrontendRequest` AppEvent (after `ClaimFrontendRequest`). The first answer wins;
    /// an answer for an unknown `request_id` does nothing.
    AnswerFrontendRequest {
        session_id: SessionId,
        request_id: String,
        answer: FrontendAnswer,
    },
    /// Reads the JSON at an https URL, e.g. a theme's shadcn registry item (tweakcn), for the app to import.
    FetchJson {
        url: String,
    },
    /// Where new Worktrees go (`WorktreeDir`).
    GetWorktreeDir,
    /// `dir`: relative to the repository folder, or absolute (`~` is home). None resets to `.harness`.
    SetWorktreeDir {
        dir: Option<String>,
    },
    /// What new Session branches start with (`BranchPrefix`).
    GetBranchPrefix,
    /// None resets to `harness`.
    SetBranchPrefix {
        prefix: Option<BranchPrefix>,
    },
    /// Custom Instructions scopes: Global, then every repository known from Sessions or saved
    /// instructions (`Instructions`).
    ListInstructions,
    /// The saved text of a scope (`InstructionsText`, empty when none).
    GetInstructions {
        scope: InstructionsScope,
    },
    /// Saves a scope's text; empty (or only whitespace) deletes it.
    SetInstructions {
        scope: InstructionsScope,
        text: String,
    },
    /// Moves a repository's instructions to another folder (it was moved); `to` must exist and counts as its main
    /// checkout when it is a Worktree. Fails when `to` already has some. Returns `InstructionsMoved`.
    MoveInstructions {
        from: String,
        to: String,
    },
    /// The user's editor for "Open in editor" (None until chosen).
    GetEditor,
    SetEditor {
        editor: Option<Editor>,
    },
    /// Opens the Session's folder, or `path` (relative, absolute or `~/…`, at `line`), in the user's editor. A file
    /// outside the folder follows the rules of `ReadSessionFile`.
    OpenInEditor {
        session_id: SessionId,
        #[serde(default)]
        path: Option<String>,
        #[serde(default)]
        line: Option<u32>,
    },
    /// Opens a file-backed panel's source (ADR 0023) in the user's editor. `name` as for `PanelSourceRead`; the file
    /// must exist. The Session Directory is in the hidden data dir, so this skips `OpenInEditor`'s hidden-folder check.
    OpenPanelSource {
        session_id: SessionId,
        name: String,
    },
    /// Writes `markdown` to `<Session dir>/plans/<name>.md` (`name` is cut to `[a-z0-9-]`) and returns the path
    /// (`PlanFile`). With `open_in_editor` it also opens that file in the user's editor.
    ExportPlan {
        session_id: SessionId,
        name: String,
        markdown: String,
        #[serde(default)]
        open_in_editor: bool,
    },
    /// Files in the Session's folder: relative paths, `/` separators, sorted. In a git repository, the files `.gitignore`
    /// does not exclude; elsewhere, all but hidden and build folders. Capped. Replies `SessionFiles`.
    ListSessionFiles {
        session_id: SessionId,
    },
    /// Lines `start..=end` (1-based, clipped; default: the whole file) of a text file (relative to the Session's
    /// folder, absolute, or `~/…`; a relative path may also be the end of one, see `editor::find_by_suffix`), e.g.
    /// for a file reference in a message. Fails for files missing, too large, binary or not UTF-8. A file outside the
    /// folder that can hold secrets (`editor::sensitive`) fails with `NeedsApproval` until `ApproveSessionFile`.
    ReadSessionFile {
        session_id: SessionId,
        path: String,
        #[serde(default)]
        start: Option<u32>,
        #[serde(default)]
        end: Option<u32>,
    },
    /// Lets the Session read a text file outside its folder that can hold secrets (`ReadSessionFile` fails with
    /// `NeedsApproval` for it). Kept with the Session, by the file's real path.
    ApproveSessionFile {
        session_id: SessionId,
        path: String,
    },
    /// Takes back `ApproveSessionFile` for that file.
    RevokeSessionFile {
        session_id: SessionId,
        path: String,
    },
    /// The Session State (ADR 0015).
    GetState {
        session_id: SessionId,
    },
    /// Changes the Session State as the user (e.g. a bound UI component).
    PatchState {
        session_id: SessionId,
        ops: Vec<StatePatchOp>,
    },
    /// A Frontend Tool item failed in the UI (e.g. a script error in a render_ui Html frame).
    /// `item` is the call's `id`, or its `call_id` when it has none. Logged as `FrontendError`
    /// (repeats and items that are gone are ignored) so the Agent learns about it.
    ReportFrontendError {
        session_id: SessionId,
        tool: String,
        item: String,
        message: String,
    },
    /// Renames a `render_ui` panel and sets its icon as the user: a full override that stays when
    /// the Agent calls again with that id. Title is trimmed and cut to 80 characters; empty or
    /// absent values (both: back to the Agent's) fall back to the Agent's. Logged as `PanelEdited`.
    /// Not for a Shared Artifact (see `RenameSharedArtifact`).
    EditPanel {
        session_id: SessionId,
        item_id: String,
        #[serde(default)]
        title: Option<String>,
        #[serde(default)]
        icon: Option<String>,
    },
    /// Deletes a `render_ui` panel: its file in `panels/` is removed, then `PanelDeleted` is logged.
    /// It comes back only when the Agent calls with that id again. Refuses a Shared Artifact (use
    /// `DetachSharedArtifact`).
    DeletePanel {
        session_id: SessionId,
        item_id: String,
    },
    /// An image in `frontend/` (base64), e.g. one a Frontend Tool call named.
    FrontendReadImage {
        session_id: SessionId,
        path: String,
    },
    /// Writes a file of the Session's Frontend state; returns its new hash (`FileHash`).
    /// Refused (`conflict`) when `base_hash` is set and the file's hash is no longer it (empty: the
    /// file must not exist); without it the write always wins.
    FrontendWrite {
        session_id: SessionId,
        path: String,
        content: String,
        #[serde(default)]
        base_hash: Option<String>,
    },
    /// Copies files into `frontend/<dir>/`, e.g. dropped on the canvas (`dir` "canvas/files"),
    /// and returns `AddedFiles`. `dir`: a folder of plain names, not `tools` or `files` (the
    /// core's). A clashing name gets a suffix (`a-2.png`): never overwrites. Images (PNG, JPEG,
    /// GIF, WebP) up to 20 MB, other files up to 100 MB; one refused file refuses all.
    FrontendAddFiles {
        session_id: SessionId,
        dir: String,
        files: Vec<AttachmentInput>,
    },
    /// Like `FrontendAddFiles` with path inputs, for files an Agent names: each `source` is an
    /// absolute path or relative to the Workspace's primary folder, and its real path (links and
    /// `..` resolved) must be inside the Workspace or the Session Directory (else `policy_denied`
    /// naming both folders). Returns `AddedFiles`.
    FrontendAddSourceFiles {
        session_id: SessionId,
        dir: String,
        sources: Vec<String>,
    },
    /// Copies files another Session's Frontend added into this Session's `frontend/<dir>/`, like
    /// `FrontendAddFiles`: a board element pasted from another Session's board (ADR 0040). Each of
    /// `paths` is relative to `from_session_id`'s `frontend/` and must be a file a Frontend added
    /// there (`not_found` else, and when that Session is unknown). Returns `AddedFiles` in order.
    FrontendCopyFiles {
        session_id: SessionId,
        dir: String,
        from_session_id: SessionId,
        paths: Vec<String>,
    },
    /// Opens a file a Frontend added (`path` relative to `frontend/`) in its default app: a regular
    /// file in a folder of `frontend/` (never a top-level file, never in `tools/` or `files/`).
    FrontendOpenFile {
        session_id: SessionId,
        path: String,
    },
    /// The preview of a web page (`LinkPreview`, ADR 0036): its Open Graph tags, else its title,
    /// description and icon. Reads the first 512 KB of the page, https only (an `http://` URL is
    /// tried as `https://`), public hosts only (never this machine or a private network). Kept in
    /// memory for an hour; `fresh` reads the page again. With `image_dir`, the preview image (PNG,
    /// JPEG, GIF or WebP, up to 5 MB) is also copied into `frontend/<image_dir>/`, named by its
    /// content (the same image is stored once; `LinkPreview::image_file`); an image that cannot be
    /// read or stored leaves it null and is no error.
    FrontendLinkPreview {
        session_id: SessionId,
        url: String,
        #[serde(default)]
        fresh: bool,
        #[serde(default)]
        image_dir: Option<String>,
    },
    /// Files under `dir` (recursive, relative to `frontend/`).
    FrontendList {
        session_id: SessionId,
        #[serde(default)]
        dir: String,
    },
    /// Branches of the repository containing `folder`.
    ListBranches {
        folder: String,
    },
    /// Diff of the repository containing `folder` (an absolute path), with no Session: the whole repository, like
    /// `git status`. `from` defaults to where its changes start (fork point from the default branch, else upstream,
    /// else HEAD; never fetches); `to` defaults to the working tree now.
    FolderGitDiff {
        folder: String,
        from: Option<String>,
        to: Option<String>,
    },
    /// Commits since where the changes of the repository containing `folder` start (see FolderGitDiff), newest first.
    FolderGitLog {
        folder: String,
    },
    /// A file's content at `rev` in the repository containing `folder`; empty if absent there.
    FolderGitShowFile {
        folder: String,
        rev: String,
        path: String,
    },
    /// Open pull requests of the GitHub repository containing `folder` (via `gh`). Fails when
    /// `gh` is missing, not signed in, or the folder has no GitHub remote.
    ListPullRequests {
        folder: String,
        #[serde(default)]
        filter: PrFilter,
    },
    /// Fast-forwards a local `branch` of the repository containing `folder` to its `origin` counterpart:
    /// a pull when it is checked out in `folder`, else a fetch into the branch (fails when it is checked
    /// out elsewhere or has diverged).
    UpdateBranch {
        folder: String,
        branch: String,
    },
    /// Names the Session. Titles the Agent sends no longer replace it.
    SetSessionTitle {
        session_id: SessionId,
        title: String,
    },
    /// Back to the automatic title: the Agent's last, else the first prompt's. Agent titles replace it again.
    ResetSessionTitle {
        session_id: SessionId,
    },
    /// The user viewed the Session: clears `SessionSummary::unseen`.
    MarkSessionSeen {
        session_id: SessionId,
    },
    /// Stops the Agent; a Worktree is WIP-committed (when dirty) and removed, its branch kept.
    ArchiveSession {
        session_id: SessionId,
    },
    /// Restores an archived Session's Worktree.
    UnarchiveSession {
        session_id: SessionId,
    },
    /// Deletes the Session and its Worktree and branch. Refuses unmerged or uncommitted work
    /// unless `force`.
    DeleteSession {
        session_id: SessionId,
        #[serde(default)]
        force: bool,
    },
    /// Deletes a Quick Session that nobody used: no prompt was sent and its folder is empty.
    /// Does nothing for any other Session or an unknown id, so an out-of-date caller loses no work.
    DiscardEmptySession {
        session_id: SessionId,
    },
    GitStatus {
        session_id: SessionId,
    },
    /// Diff of the Workspace. `from` defaults to where the Session's changes start (merge base
    /// with the Worktree's base branch, else HEAD); `to` defaults to the working tree now.
    GitDiff {
        session_id: SessionId,
        from: Option<String>,
        to: Option<String>,
    },
    /// Commits since where the Session's changes start (see GitDiff), newest first.
    GitLog {
        session_id: SessionId,
    },
    /// A file's content at `rev` (a commit or tree id, e.g. `Diff.from`/`Diff.to`); empty if absent there.
    GitShowFile {
        session_id: SessionId,
        rev: String,
        path: String,
    },
    /// Stages everything and commits (hooks run).
    GitCommit {
        session_id: SessionId,
        message: String,
    },
    /// Pushes the current branch to `origin`, setting upstream.
    GitPush {
        session_id: SessionId,
    },
    /// What PR references in this Session resolve against: its GitHub repo (`upstream`, else `origin`), the repos of
    /// all Sessions (best first) and the `gh` user.
    PrContext {
        session_id: SessionId,
    },
    /// PRs by reference via `gh`, in the same order; `None` for one that does not exist. Cached.
    LookupPrs {
        session_id: SessionId,
        refs: Vec<PrRefKey>,
    },
    /// What a PR preview shows beyond `PrInfo` (GitHub GraphQL): `None` when the PR does not exist. Cached a minute.
    PrDetails {
        session_id: SessionId,
        key: PrRefKey,
    },
    /// Up to 30 PRs of `repo` in any state, the user's own first; `query` matches titles.
    SearchPrs {
        session_id: SessionId,
        repo: RepoId,
        query: Option<String>,
    },
    /// The Session's GitHub repo, the PR it works on (the one it started from, else the newest PR, open
    /// first, whose head is the current branch) and `base`, where the branch merges to: the Worktree's
    /// base, else the PR's, else the remote's default branch. `repo` and `pr` None without a GitHub
    /// remote; `pr` None without `gh`. Cached like PR references, unless `refresh` (drops the cached
    /// PR the Session started from).
    BranchPr {
        session_id: SessionId,
        #[serde(default)]
        refresh: bool,
    },
    /// The Linear connection and settings. `refresh` asks Linear again instead of the cached answer (10 min).
    LinearStatus {
        #[serde(default)]
        refresh: bool,
    },
    /// Checks a Linear personal API key with Linear, then stores it in the Keychain. A rejected key
    /// fails with `AuthRequired` and is not stored. Returns `LinearStatus`; sends `LinearChanged`.
    LinearSetKey {
        key: String,
    },
    /// Removes the Linear key from the Keychain (`LINEAR_API_KEY` stays). Returns `LinearStatus`;
    /// sends `LinearChanged`.
    LinearClearKey,
    /// Linear issues by key (`HAR-12`), in the same order. Cached. Fails with `AuthRequired` without a key.
    LookupIssues {
        keys: Vec<String>,
    },
    /// Up to 25 Linear issues: without `query` the user's open assigned issues, with a key that one
    /// issue, else a text search. Fails with `AuthRequired` without a key.
    SearchIssues {
        #[serde(default)]
        query: Option<String>,
    },
    /// The GitHub user (`gh`), for Settings.
    GithubStatus,
    /// The Session's Terminal tabs (a first one exists implicitly; ADR 0017).
    ListTerminals {
        session_id: SessionId,
    },
    /// A new Terminal tab; its shell starts on the first attach. Returns its id.
    TerminalOpen {
        session_id: SessionId,
    },
    /// Kills the tab's shell and removes the tab.
    TerminalClose {
        session_id: SessionId,
        terminal_id: u32,
    },
    /// Keystrokes or pasted text for a Terminal (attach first, ADR 0017).
    TerminalInput {
        session_id: SessionId,
        terminal_id: u32,
        data: String,
    },
    TerminalResize {
        session_id: SessionId,
        terminal_id: u32,
        cols: u16,
        rows: u16,
    },
    /// The Frontend has drawn `bytes` of Terminal output (flow control).
    TerminalAck {
        session_id: SessionId,
        terminal_id: u32,
        bytes: u32,
    },
    /// Ends the tab's shell; the tab stays and the next attach starts a new one.
    TerminalKill {
        session_id: SessionId,
        terminal_id: u32,
    },
    /// The Session's Apps with their state (ADR 0035); definitions come from `AppDefined` Events.
    ListApps {
        session_id: SessionId,
    },
    /// Starts an App (the user's click: never asks). Returns at once; its state moves on with
    /// `AppsChanged`. A port-only App checks its port.
    AppStart {
        session_id: SessionId,
        app_id: String,
    },
    /// Stops an App's process group (SIGTERM, then SIGKILL after 3 s).
    AppStop {
        session_id: SessionId,
        app_id: String,
    },
    AppRestart {
        session_id: SessionId,
        app_id: String,
    },
    /// Stops the App and logs `AppRemoved`. Its files stay.
    AppRemove {
        session_id: SessionId,
        app_id: String,
    },
    /// The App's log lines with `seq >= from` (kept while the Harness runs, 256 KB per App).
    AppLogRead {
        session_id: SessionId,
        app_id: String,
        #[specta(type = specta_typescript::Number)]
        from: u64,
    },
    /// Start a Turn in a Thread (Main Thread when `thread_id` is absent). Returns immediately;
    /// progress arrives as Events.
    Prompt {
        session_id: SessionId,
        thread_id: Option<ThreadId>,
        text: String,
        /// Sent after `text`, in order. `text` may be empty when there are attachments.
        #[serde(default)]
        attachments: Vec<AttachmentInput>,
        /// Pending Review Comments this prompt carries: they become open once it is accepted.
        #[serde(default)]
        comment_ids: Vec<String>,
        /// Stopped Voice Recordings of this Session this prompt carries (ADR 0047). Each one's
        /// `timeline.md` goes with the prompt as the attachment `voice-timeline.md`, the Turn lists
        /// them in `TurnStarted.voice`, and each recording's outcome becomes `sent`.
        #[serde(default)]
        voice_recording_ids: Vec<String>,
    },
    /// Adds a pending Review Comment (ADR 0027) as the user. Returns it.
    AddComment {
        session_id: SessionId,
        path: String,
        line: u32,
        side: Option<CommentSide>,
        code: String,
        text: String,
    },
    /// Changes a pending comment's text.
    EditComment {
        session_id: SessionId,
        id: String,
        text: String,
    },
    /// Deletes a pending comment.
    DeleteComment {
        session_id: SessionId,
        id: String,
    },
    /// Resolves an open comment as the user.
    ResolveComment {
        session_id: SessionId,
        id: String,
    },
    Cancel {
        session_id: SessionId,
        thread_id: Option<ThreadId>,
    },
    /// Starts the Agent and the Main Thread's Agent Session in the background, so its config
    /// options (models, modes) arrive before the first prompt. Returns at once; failures show up
    /// as events. Views send it when they open a Session. A no-op once the Main Thread has had an
    /// Agent Session: a stopped Agent is resumed by the next prompt, not by opening a View.
    WarmUp {
        session_id: SessionId,
    },
    /// Starts a new Agent Session for a Thread, seeded with a transcript of the Thread so far. The
    /// way out of a Thread whose Agent Session cannot be restored. `text`, when given, is prompted
    /// right away, with `attachments`.
    ContinueWithSummary {
        session_id: SessionId,
        thread_id: Option<ThreadId>,
        text: Option<String>,
        #[serde(default)]
        attachments: Vec<AttachmentInput>,
    },
    /// Opens a Side Thread on the Session's Agent. `seed` is given to the Agent with its first
    /// prompt. `source` says how its Agent Session starts (a fork of the Main Thread's, a text
    /// seed of the Main Thread's transcript, or fresh without it).
    StartSideThread {
        session_id: SessionId,
        #[serde(default)]
        seed: Option<String>,
        #[serde(default)]
        source: ThreadStart,
        /// The mode option value the Side Thread starts in. `None`, or a value the Agent does not
        /// offer, starts it in the mode that asks before writes.
        #[serde(default)]
        mode: Option<String>,
        /// Makes it an Inline Thread: the quoted text in a finished Main Thread agent message. Not
        /// allowed with `source: Fresh`.
        #[serde(default)]
        anchor: Option<TextAnchor>,
    },
    /// Resolves (`resolved: true`) or reopens a Side Thread. Nothing happens when it is already in
    /// that state. The Main Thread cannot be resolved.
    ResolveSideThread {
        session_id: SessionId,
        thread_id: ThreadId,
        resolved: bool,
    },
    ResolvePermission {
        session_id: SessionId,
        request_id: String,
        /// `None` answers "cancelled". Choosing an `*_always` option also adds a Session rule.
        option_id: Option<String>,
        /// With an `*_always` option, the rule applies to every Session (Global scope) instead of this Session.
        #[serde(default)]
        global: bool,
    },
    ListPermissionRules,
    AddPermissionRule {
        rule: NewPermissionRule,
    },
    RemovePermissionRule {
        rule_id: String,
    },
    SetConfigOption {
        session_id: SessionId,
        thread_id: Option<ThreadId>,
        config_id: String,
        value: String,
    },
    SetMode {
        session_id: SessionId,
        thread_id: Option<ThreadId>,
        mode_id: String,
    },
    /// Reads a stored attachment (base64). Only files in the Session Directory's `attachments/`.
    ReadAttachment {
        session_id: SessionId,
        path: String,
    },
    /// Reads an image file picked or dropped in the prompt box (base64), for its preview and
    /// scaling. Only image files by extension.
    ReadImageFile {
        path: String,
    },
    /// Shared Artifacts (ADR 0024), most recently updated first. With `query`: at most 20 whose
    /// title or content contains it (case-insensitive), title matches first, each with a snippet.
    ListSharedArtifacts {
        #[serde(default)]
        query: Option<String>,
    },
    /// A Shared Artifact's meta, content, hash and state. Needs no Session.
    SharedArtifactRead {
        id: String,
    },
    /// Makes a Session's `render_ui` item (`item_id`) shared: its file or tree moves to `shared/`,
    /// the item then shows `source: "shared:<id>"`, and the Session is attached.
    ShareArtifact {
        session_id: SessionId,
        item_id: String,
    },
    /// Shares a copy of Markdown from a message (a Mermaid diagram or a table) as a new `md`
    /// Shared Artifact and attaches the Session.
    ShareMarkdown {
        session_id: SessionId,
        markdown: String,
        #[serde(default)]
        title: Option<String>,
        /// The block's key in the Frontend, kept in `created_by.origin`.
        #[serde(default)]
        origin: Option<String>,
    },
    AttachSharedArtifact {
        session_id: SessionId,
        id: String,
    },
    DetachSharedArtifact {
        session_id: SessionId,
        id: String,
    },
    /// Sets a Shared Artifact's title and, when given, its icon (`""` clears it).
    RenameSharedArtifact {
        id: String,
        title: String,
        #[serde(default)]
        icon: Option<String>,
    },
    /// Removes the Shared Artifact's folder. Items that show it then show it as missing.
    DeleteSharedArtifact {
        id: String,
    },
    /// Opens a Shared Artifact's content file in the user's editor. Needs no Session.
    OpenSharedInEditor {
        id: String,
    },
    /// Changes a Shared Artifact's state as the user. With `session_id`, that Session logs
    /// `ArtifactStateChanged`; without, nothing is logged (the no-Session view).
    PatchArtifactState {
        id: String,
        ops: Vec<StatePatchOp>,
        #[serde(default)]
        session_id: Option<SessionId>,
    },
    /// All Tasks (ADR 0028), oldest first.
    ListTasks,
    ReadTask {
        id: String,
    },
    /// A new Task, last among its siblings. With `session_id`, that Session is its origin.
    CreateTask {
        title: String,
        #[serde(default)]
        body: Option<String>,
        #[serde(default)]
        parent_id: Option<String>,
        #[serde(default)]
        session_id: Option<SessionId>,
        #[serde(default)]
        status: Option<TaskStatus>,
        #[serde(default)]
        priority: Option<TaskPriority>,
        /// `YYYY-MM-DD`.
        #[serde(default)]
        due: Option<String>,
        #[serde(default)]
        upstream: Option<TaskUpstream>,
        #[serde(default)]
        deps: Vec<TaskDep>,
        #[serde(default)]
        props: std::collections::BTreeMap<String, String>,
    },
    /// Changes a Task's fields. A `patch.body` is refused (`conflict`) when the body changed after
    /// `base_updated_ms` (the `updated_ms` the editor loaded).
    UpdateTask {
        id: String,
        patch: TaskPatch,
        #[serde(default)]
        #[specta(type = Option<specta_typescript::Number>)]
        base_updated_ms: Option<i64>,
    },
    /// Puts a Task under `parent_id` (`None`: top level), before its sibling `before` (`None`: last).
    /// Refuses the Task itself or one of its descendants as the parent.
    MoveTask {
        id: String,
        #[serde(default)]
        parent_id: Option<String>,
        #[serde(default)]
        before: Option<String>,
    },
    /// Deletes a Task; its children move to its parent.
    DeleteTask {
        id: String,
    },
    /// Copies files into the Task's `files/`.
    AddTaskAssets {
        id: String,
        files: Vec<AttachmentInput>,
    },
    RemoveTaskAsset {
        id: String,
        name: String,
    },
    /// A Task asset (base64), as `ReadAttachment`.
    ReadTaskAsset {
        id: String,
        name: String,
    },
    /// How much of a Session's Main Thread a transcript keeps (the Start Session dialog shows it
    /// for the origin transcript).
    ReadTranscriptSize {
        session_id: SessionId,
    },
    /// A Session's Session Note (ADR 0028).
    ReadNote {
        session_id: SessionId,
    },
    /// Replaces the Session Note. Refused (`conflict`) when `base_hash` is set and the note's
    /// hash is no longer it (another window wrote it); without it the write always wins.
    WriteNote {
        session_id: SessionId,
        content: String,
        #[serde(default)]
        base_hash: Option<String>,
    },
    /// Copies images into the Session Note's `attachments/note/`.
    AddNoteImages {
        session_id: SessionId,
        files: Vec<AttachmentInput>,
    },
    /// Deletes one of the Session Note's images: `path` as in `Note::images`. Only files directly
    /// in `attachments/note/`.
    RemoveNoteImage {
        session_id: SessionId,
        path: String,
    },
    /// Full-text search over Sessions, messages, panels, Shared Artifacts and Tasks (the Search
    /// Index, ADR 0037), plus open Terminals and running Apps. `query` is plain text: words must all
    /// match, the last one as a prefix, `"quoted phrases"` as phrases. Answers `SearchResults`.
    Search {
        query: String,
        #[serde(default)]
        scopes: Vec<SearchScope>,
        #[serde(default)]
        filters: SearchFilters,
        /// Most hits after collapse (default 40, at most 200).
        #[serde(default)]
        limit: Option<u32>,
        /// Also find by meaning (semantic search, v2), when an embedder is ready. Off: full text only.
        #[serde(default)]
        semantic: bool,
    },
    /// Drops the Search Index and builds it again from the Session Logs and files, in the
    /// background. Search keeps working on the partial index meanwhile.
    RebuildSearchIndex,
    /// Deletes the downloaded embed helper and model of semantic search (v2). Fails while
    /// semantic search is on (`SearchSettings.semantic`). Turning it on again downloads them again.
    RemoveSemanticDownloads,
    /// Stops a Voice Recording (ADR 0047; started with the host's `voice_start`): the helper
    /// decodes the rest, the core merges words and `actions` into the timeline, writes the Voice
    /// Bundle and logs `VoiceRecorded`. Returns `VoiceStopped`. The outcome stays open until a
    /// `Prompt` sends it or `VoiceDiscard`.
    VoiceStop {
        session_id: SessionId,
        recording_id: String,
        #[serde(default)]
        actions: Vec<VoiceAction>,
        #[serde(default)]
        clock: VoiceClock,
    },
    /// Ends a Voice Recording without text (outcome `cancelled`). The bundle stays for debugging.
    VoiceCancel {
        session_id: SessionId,
        recording_id: String,
    },
    /// The user threw a recording's text away (outcome `discarded`). A recording that still runs
    /// is ended first. The bundle stays.
    VoiceDiscard {
        session_id: SessionId,
        recording_id: String,
    },
    /// Whether voice input can be used now. Returns `VoiceStatus`.
    GetVoiceStatus,
    /// Deletes the downloaded voice helper and models. Fails while voice input is on
    /// (`VoiceSettings.enabled`).
    RemoveVoiceDownloads,
}

/// One Session State patch operation (lenient JSON Patch, see `state.rs`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "op", rename_all = "lowercase")]
pub enum StatePatchOp {
    Add {
        path: String,
        #[specta(type = specta_typescript::Unknown)]
        value: Json,
    },
    Replace {
        path: String,
        #[specta(type = specta_typescript::Unknown)]
        value: Json,
    },
    Remove {
        path: String,
    },
    Test {
        path: String,
        #[specta(type = specta_typescript::Unknown)]
        value: Json,
    },
}

/// Who changed the Session State.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum StateWriter {
    Agent,
    User,
}

/// A file given with a prompt.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AttachmentInput {
    /// A file on disk. Images are copied into the Session; other files are referenced in place.
    Path { path: String },
    /// Pasted bytes, stored in the Session. `data` is base64 (standard alphabet, no `data:` prefix).
    Data { name: String, mime: String, data: String },
}

/// An attachment as sent with a Turn.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct Attachment {
    pub name: String,
    pub mime: String,
    /// Absolute path: the stored copy in `attachments/`, or the original file.
    pub path: String,
    pub kind: AttachmentKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum AttachmentKind {
    Image,
    File,
}

#[cfg(test)]
mod tests {
    use super::Command;

    /// A `FrontendWrite` from before `base_hash` still parses, as a write that always wins.
    #[test]
    fn prompt_without_voice_recording_ids_parses() {
        let cmd: Command = serde_json::from_str(r#"{"type":"Prompt","session_id":"s1","thread_id":null,"text":"hi"}"#).unwrap();
        assert!(matches!(cmd, Command::Prompt { voice_recording_ids, .. } if voice_recording_ids.is_empty()));
        let cmd: Command = serde_json::from_str(r#"{"type":"VoiceStop","session_id":"s1","recording_id":"rec_1"}"#).unwrap();
        assert!(matches!(cmd, Command::VoiceStop { actions, .. } if actions.is_empty()));
    }

    #[test]
    fn frontend_write_without_base_hash_parses() {
        let cmd: Command = serde_json::from_str(r#"{"type":"FrontendWrite","session_id":"s1","path":"canvas.json","content":"{}"}"#).unwrap();
        assert!(matches!(cmd, Command::FrontendWrite { base_hash: None, .. }));
    }
}
