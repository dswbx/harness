//! Linear types: settings, issues and the connection status (`linear/`).

use serde::{Deserialize, Serialize};
use specta::Type;

/// Linear settings (`AppSettingKey::Linear`, `linear.json`). Missing fields take their defaults, so
/// an older or hand-edited file still loads.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default)]
pub struct LinearSettings {
    /// Team keys (e.g. `HAR`) whose bare issue keys (`HAR-12`) become Issue Chips. Linear URLs always do.
    pub prefixes: Vec<String>,
    /// Send the referenced issues with a message as an attachment.
    pub issue_context: bool,
    /// The `linear_get` and `linear_search` tools of the Harness MCP answer.
    pub agent_tools: bool,
}

impl Default for LinearSettings {
    fn default() -> Self {
        Self { prefixes: Vec::new(), issue_context: true, agent_tools: true }
    }
}

/// The type of a Linear workflow state. A type Linear adds later reads as `other`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum LinearStateType {
    Triage,
    Backlog,
    Unstarted,
    Started,
    Completed,
    Canceled,
    #[serde(other)]
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct LinearState {
    pub name: String,
    #[serde(rename = "type")]
    pub kind: LinearStateType,
    /// Hex color, e.g. `#f2c94c`.
    pub color: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct LinearTeam {
    /// e.g. `HAR`.
    pub key: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct LinearLabel {
    pub name: String,
    pub color: String,
}

/// Another issue a `LinearIssue` points to (parent, sub-issue, blocking or blocked).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct LinearIssueRef {
    /// The issue key, e.g. `HAR-12`.
    pub identifier: String,
    pub url: String,
    pub title: String,
}

/// A Linear issue as the Harness shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct LinearIssue {
    /// The issue key, e.g. `HAR-12`.
    pub identifier: String,
    pub title: String,
    pub url: String,
    pub state: LinearState,
    /// 0 none, 1 urgent, 2 high, 3 medium, 4 low.
    pub priority: u8,
    /// e.g. `High`.
    pub priority_label: String,
    /// The assignee's name.
    pub assignee: Option<String>,
    /// The project's name.
    pub project: Option<String>,
    /// The project milestone's name.
    #[serde(default)]
    pub milestone: Option<String>,
    /// The estimate as the team shows it: `3 points`, or a T-shirt size (`M`). None: not set.
    #[serde(default)]
    pub estimate: Option<String>,
    pub team: LinearTeam,
    pub labels: Vec<LinearLabel>,
    /// The Markdown description, whole up to a safety cap of 20 000 characters (a cut one ends in `…`).
    pub description: Option<String>,
    /// ISO 8601.
    pub updated_at: String,
    /// The parent issue.
    #[serde(default)]
    pub parent: Option<LinearIssueRef>,
    /// Sub-issues, at most 50.
    #[serde(default)]
    pub children: Vec<LinearIssueRef>,
    /// Issues this one blocks, at most 50.
    #[serde(default)]
    pub blocks: Vec<LinearIssueRef>,
    /// Issues that block this one, at most 50.
    #[serde(default)]
    pub blocked_by: Vec<LinearIssueRef>,
}

/// One looked-up issue key.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum LinearIssueEntry {
    Found {
        issue: Box<LinearIssue>,
    },
    /// No such issue, an invalid key, or an issue the key cannot see (Linear answers "not found" for both).
    Missing,
    NoAccess,
}

/// Where the API key comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum LinearKeySource {
    /// `LINEAR_API_KEY`: it wins over the Keychain, and the app cannot remove it.
    Env,
    Keychain,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct LinearWorkspace {
    pub name: String,
    /// The workspace part of its URLs: `https://linear.app/<url_key>/...`.
    pub url_key: String,
}

/// The Linear connection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct LinearStatus {
    /// A key is set and Linear has not rejected it. Linear unreachable on the last check: still
    /// true, with `error` set (workspace and teams may be missing).
    pub connected: bool,
    /// None: no key.
    pub source: Option<LinearKeySource>,
    pub workspace: Option<LinearWorkspace>,
    /// The user's name.
    pub user: Option<String>,
    pub teams: Vec<LinearTeam>,
    pub settings: LinearSettings,
    /// Why the last check failed (a rejected key, no network).
    pub error: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_fill_defaults() {
        let partial: LinearSettings = serde_json::from_value(serde_json::json!({ "prefixes": ["HAR"] })).unwrap();
        assert_eq!(partial, LinearSettings { prefixes: vec!["HAR".into()], ..Default::default() });
        let empty: LinearSettings = serde_json::from_value(serde_json::json!({})).unwrap();
        assert_eq!(empty, LinearSettings::default());
        assert_eq!(serde_json::to_value(LinearSettings::default()).unwrap(), serde_json::json!({ "prefixes": [], "issue_context": true, "agent_tools": true }));
    }

    #[test]
    fn an_unknown_state_type_is_other() {
        let s: LinearState = serde_json::from_value(serde_json::json!({ "name": "Dup", "type": "duplicate", "color": "#000" })).unwrap();
        assert_eq!(s.kind, LinearStateType::Other);
        let entry = serde_json::to_value(LinearIssueEntry::NoAccess).unwrap();
        assert_eq!(entry, serde_json::json!({ "status": "no_access" }));
    }
}
