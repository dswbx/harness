//! What a Command returns.

use serde::{Deserialize, Serialize};
use specta::Type;

use super::*;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "type")]
pub enum CommandResult {
    Ok,
    /// `AddComment`.
    Comment {
        comment: LineComment,
    },
    Notices {
        notices: Vec<StartupNotice>,
    },
    Agents {
        agents: Vec<AgentInfo>,
    },
    Registry {
        agents: Vec<RegistryAgent>,
    },
    AgentInstalled {
        agent: AgentInfo,
    },
    AgentUpdates {
        updates: AgentUpdates,
    },
    AgentSettings {
        settings: AgentSettingsInfo,
    },
    AgentProcesses {
        processes: Vec<AgentProcessInfo>,
    },
    /// `restarted`: Sessions whose Agent process was stopped; `skipped`: working ones left running.
    AgentsRestarted {
        restarted: Vec<SessionId>,
        skipped: Vec<SessionId>,
    },
    AgentAccounts {
        agents: Vec<AgentAccountsInfo>,
    },
    /// `ResolveAgentAccount`.
    Account {
        account_id: String,
    },
    Frontends {
        frontends: Vec<FrontendManifest>,
    },
    Sessions {
        sessions: Vec<SessionSummary>,
    },
    SessionCreated {
        session_id: SessionId,
    },
    /// `forked`: the Agent Session will be a fork of the Main Thread's. The Thread's
    /// `AgentSessionStarted` boundary tells how it started (a fork can fall back to a seed).
    ThreadStarted {
        thread_id: ThreadId,
        forked: bool,
    },
    Branches {
        branches: Branches,
    },
    PullRequests {
        prs: Vec<PullRequest>,
    },
    /// `me`: the `gh` user, None when `gh` is not signed in.
    PrContext {
        session_repo: Option<RepoId>,
        known_repos: Vec<KnownRepo>,
        me: Option<String>,
    },
    PrLookup {
        prs: Vec<Option<PrInfo>>,
    },
    PrSearch {
        prs: Vec<PrInfo>,
    },
    PrDetails {
        details: Option<PrDetails>,
    },
    LinearStatus {
        status: LinearStatus,
    },
    /// `LookupIssues`, in the order of `keys`.
    LinearIssues {
        issues: Vec<LinearIssueEntry>,
    },
    LinearSearch {
        issues: Vec<LinearIssue>,
    },
    /// `login`: None when `gh` is not signed in.
    GithubStatus {
        login: Option<String>,
    },
    BranchPr {
        repo: Option<RepoId>,
        pr: Option<PrInfo>,
        base: Option<String>,
    },
    GitStatus {
        status: GitStatus,
    },
    GitLog {
        commits: Vec<Commit>,
    },
    Terminals {
        terminals: Vec<TerminalInfo>,
    },
    TerminalOpened {
        terminal_id: u32,
    },
    Apps {
        apps: Vec<AppInfo>,
    },
    /// `AppLogRead`: `next` is the `from` of the next read.
    AppLog {
        lines: Vec<AppLogLine>,
        #[specta(type = specta_typescript::Number)]
        next: u64,
    },
    Diff {
        diff: Diff,
    },
    Committed {
        commit: String,
    },
    McpServers {
        servers: Vec<McpServerDef>,
    },
    McpServerSaved {
        server: McpServerDef,
    },
    FileContent {
        content: String,
    },
    /// A file of the Session's Frontend state (`FrontendRead`): `content` null and `hash` empty
    /// when it does not exist; else `hash` is the sha256 of `content` (hex). `path`: the file,
    /// absolute (so a Frontend knows where `frontend/` is).
    FrontendFile {
        content: Option<String>,
        hash: String,
        path: String,
    },
    /// `FrontendAddFiles`: one per file, in the order given.
    AddedFiles {
        files: Vec<AddedFile>,
    },
    /// `FrontendLinkPreview`.
    LinkPreview {
        preview: LinkPreview,
    },
    /// `ClaimFrontendRequest`: true when this window answers the request.
    Claimed {
        claimed: bool,
    },
    /// The hash of a file just written (`FrontendWrite`, `PanelSourceWrite`), as `FrontendFile::hash`.
    FileHash {
        hash: String,
    },
    /// A panel source file; `hash`: sha256 of `content` (hex), to skip re-renders when unchanged;
    /// `mtime_ms`: when the file was last written (ms epoch, 0 when unknown); `path`: the file,
    /// absolute (for "copy path").
    PanelSource {
        content: String,
        hash: String,
        path: String,
        #[specta(type = specta_typescript::Number)]
        mtime_ms: i64,
    },
    /// `lines` start at line `start` (1-based); `total`: the file's line count; `path`: the file, relative to the
    /// folder when `scope` is `inside`, else its real path (`~/…` under the home folder, else absolute).
    FileLines {
        path: String,
        start: u32,
        lines: Vec<String>,
        total: u32,
        scope: FileScope,
    },
    State {
        #[specta(type = specta_typescript::Unknown)]
        state: Json,
    },
    Editor {
        editor: Option<Editor>,
    },
    Instructions {
        entries: Vec<InstructionsEntry>,
    },
    InstructionsText {
        text: String,
    },
    /// `MoveInstructions`: the scope the text is saved under now (the new folder's main checkout).
    InstructionsMoved {
        scope: InstructionsScope,
    },
    /// The file `ExportPlan` wrote (absolute).
    PlanFile {
        path: String,
    },
    /// Where new Worktrees go: relative to the repository folder, or absolute (`~` is home).
    WorktreeDir {
        dir: String,
    },
    /// The branch prefix setting, and the prefix it gives now (`""`: none).
    BranchPrefix {
        prefix: BranchPrefix,
        resolved: String,
    },
    /// An app setting's value, or fetched JSON (`FetchJson`).
    Json {
        #[specta(type = Option<specta_typescript::Unknown>)]
        value: Option<Json>,
    },
    Files {
        files: Vec<String>,
    },
    /// `ListSessionFiles`. `prefix`: the folder's path in its git repository (`crates/`, empty at the root or
    /// outside git), to match repo-relative paths such as git status to `files`.
    SessionFiles {
        files: Vec<String>,
        prefix: String,
    },
    PermissionRules {
        rules: Vec<PermissionRule>,
    },
    PermissionRuleAdded {
        rule: PermissionRule,
    },
    /// `data` is base64.
    Attachment {
        mime: String,
        data: String,
    },
    SharedArtifactList {
        artifacts: Vec<SharedArtifactEntry>,
    },
    /// A Shared Artifact that was shared, attached or renamed.
    SharedArtifactInfo {
        meta: SharedArtifactMeta,
    },
    /// `content`: `content.md`, `content.html` or `ui.json` (`{root, files}`, `files` relative to
    /// `dir`); `hash`: its sha256 (hex); `mtime_ms`: when it was last written (0 when unknown);
    /// `state`: the artifact's state (`{}` when none).
    SharedArtifact {
        meta: SharedArtifactMeta,
        content: String,
        hash: String,
        #[specta(type = specta_typescript::Number)]
        mtime_ms: i64,
        #[specta(type = specta_typescript::Unknown)]
        state: Json,
        /// The artifact's folder (absolute).
        dir: String,
    },
    Tasks {
        tasks: Vec<TaskSummary>,
    },
    Task {
        task: Task,
    },
    Note {
        note: Note,
    },
    /// `chars`: the length of the transcript text.
    TranscriptSize {
        size: TranscriptSize,
        chars: u32,
    },
    /// `Search`: the best hits first (live Terminal and App hits last); `counts` per kind before
    /// collapse and `limit` (see `SearchCount`).
    SearchResults {
        hits: Vec<SearchHit>,
        counts: Vec<SearchCount>,
        index: IndexState,
        /// Semantic search state (v2), also when the query did not ask for it.
        #[serde(default)]
        semantic: SemanticState,
    },
    /// `VoiceStop`: `text` is the words of all utterances; `items` the lines of the timeline the
    /// Agent gets with the prompt (words and UI actions by time, without the label fixes), which
    /// the stop puts in the editor.
    VoiceStopped {
        recording_id: String,
        text: String,
        #[serde(default)]
        items: Vec<VoiceTimelineItem>,
    },
    VoiceStatus {
        status: VoiceStatus,
    },
}

/// Where a file read for a Session is: in its folder, outside it (nothing secret), or outside and allowed by the user.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum FileScope {
    #[default]
    Inside,
    Outside,
    Allowed,
}
