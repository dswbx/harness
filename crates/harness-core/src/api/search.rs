//! Search types (ADR 0037): the `Search` Command's scopes, filters and hits.

use serde::{Deserialize, Serialize};
use specta::Type;

use super::*;

/// What a `Search` looks in. None given: all of them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum SearchScope {
    /// Session titles, folder names, branches and Agent names.
    Sessions,
    /// User and agent messages (not tool calls, thoughts or subagent text).
    Messages,
    /// Panel files (`<session dir>/panels/`).
    Panels,
    SharedArtifacts,
    Tasks,
    /// Output of open Terminals and running Apps, in memory only.
    Live,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct SearchFilters {
    /// Only this Session's hits, not collapsed (expands a Session's `more_in_session`).
    #[serde(default)]
    pub session_id: Option<SessionId>,
    /// Only hits from Sessions in this folder.
    #[serde(default)]
    pub folder: Option<String>,
    /// The folder of the Session in view: its hits rank a little higher.
    #[serde(default)]
    pub current_folder: Option<String>,
    /// Hits from archived Sessions too.
    #[serde(default)]
    pub include_archived: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum SearchKind {
    Session,
    UserMessage,
    AgentMessage,
    Panel,
    SharedArtifact,
    Task,
    /// A line in an open Terminal's output.
    Terminal,
    /// A line in a running App's log.
    AppLog,
}

/// Where the text matched.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum SearchMatch {
    Title,
    Body,
    /// In a Terminal or App buffer: gone when that shell or App ends.
    Live,
    /// Found only by meaning (semantic search, v2): no query word needs to be in the text.
    Semantic,
}

/// The in-memory buffer a live hit is in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "type")]
pub enum LiveRef {
    Terminal { terminal_id: u32 },
    App { app_id: String },
}

/// One search result. `title_ranges` and `snippet_ranges` are `[start, end)` offsets in UTF-16
/// code units into `title` and `snippet`, so TypeScript can slice them directly.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
pub struct SearchHit {
    pub kind: SearchKind,
    pub session_id: Option<SessionId>,
    /// Messages: the Thread (Main or Side Thread) the message is in.
    pub thread_id: Option<ThreadId>,
    /// Messages: the `seq` of the user message (`TurnStarted`) or of the first chunk of the agent message.
    #[specta(type = Option<specta_typescript::Number>)]
    pub seq: Option<u64>,
    /// Panels: the file name under `panels/`. Shared Artifacts and Tasks: their id.
    pub path: Option<String>,
    pub live: Option<LiveRef>,
    /// The Session's title for a Session or message hit; the file name, artifact or Task title else.
    pub title: String,
    pub snippet: String,
    pub title_ranges: Vec<[u32; 2]>,
    pub snippet_ranges: Vec<[u32; 2]>,
    #[specta(type = specta_typescript::Number)]
    pub ts_ms: i64,
    #[serde(rename = "match")]
    pub r#match: SearchMatch,
    /// More hits of this kind in the same Session, collapsed into this one.
    pub more_in_session: u32,
}

/// How many documents of a kind match (before collapse and `limit`). Only the first 5 000
/// matches of a query are counted: past that, the counts are a lower bound.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct SearchCount {
    pub kind: SearchKind,
    pub count: u32,
}

/// Whether the index has caught up with the Session Logs and files.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "type")]
pub enum IndexState {
    Ready,
    /// Building or catching up: `done` of `total` Sessions. Search works on what is indexed so far.
    Indexing {
        done: u32,
        total: u32,
    },
}

/// Semantic search (v2): whether vectors can be used, and how far embedding is. `Off`: turned off
/// or no embedder yet. `Downloading` and `Loading` come from the host (the helper and model
/// install); `Embedding`: `done` of `total` documents have vectors (search uses what is there).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(tag = "type")]
pub enum SemanticState {
    #[default]
    Off,
    /// Bytes of the helper and model downloaded so far.
    Downloading {
        #[specta(type = specta_typescript::Number)]
        done: u64,
        #[specta(type = specta_typescript::Number)]
        total: u64,
    },
    /// The model is being loaded.
    Loading,
    Embedding {
        done: u32,
        total: u32,
    },
    Ready,
    Failed {
        error: String,
    },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_json_of_older_builds_still_reads() {
        let c: Command = serde_json::from_str(r#"{"type":"Search","query":"port"}"#).unwrap();
        assert!(matches!(c, Command::Search { semantic: false, .. }));
        let r: CommandResult = serde_json::from_str(r#"{"type":"SearchResults","hits":[],"counts":[],"index":{"type":"Ready"}}"#).unwrap();
        assert!(matches!(r, CommandResult::SearchResults { semantic: SemanticState::Off, .. }));
        let s = serde_json::to_value(SemanticState::Embedding { done: 1, total: 2 }).unwrap();
        assert_eq!(s, serde_json::json!({"type": "Embedding", "done": 1, "total": 2}));
    }
}
