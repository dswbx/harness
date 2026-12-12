//! Agents and their MCP server definitions.

use serde::{Deserialize, Serialize};
use specta::Type;

/// How to launch an Agent.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct AgentInfo {
    pub id: String,
    pub name: String,
    pub command: String,
    pub args: Vec<String>,
    #[serde(default)]
    pub env: std::collections::BTreeMap<String, String>,
    #[serde(default)]
    pub source: AgentSource,
    pub version: Option<String>,
    pub icon: Option<String>,
    /// Hash, previous version, hold and last check of an installed Agent (ADR 0007).
    #[serde(default)]
    pub install: InstallInfo,
}

/// What the Harness knows about an installed Agent's files.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct InstallInfo {
    /// sha256 of the downloaded artifact (binary installs); `None` for npx/uvx.
    #[serde(default)]
    pub sha256: Option<String>,
    /// The registry listed no sha256: installed on the user's say-so.
    #[serde(default)]
    pub unverified: bool,
    /// The version kept for rollback.
    #[serde(default)]
    pub previous: Option<PreviousInstall>,
    /// Not updated while held.
    #[serde(default)]
    pub held: bool,
    /// The last conformance check (of this version, or of an update that was refused).
    #[serde(default)]
    pub check: Option<ConformanceCheck>,
}

/// Launch spec of the version an Agent can roll back to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct PreviousInstall {
    pub version: String,
    pub command: String,
    pub args: Vec<String>,
    #[serde(default)]
    pub env: std::collections::BTreeMap<String, String>,
    #[serde(default)]
    pub sha256: Option<String>,
    #[serde(default)]
    pub unverified: bool,
}

/// Result of the headless conformance check of one Agent version.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ConformanceCheck {
    pub version: Option<String>,
    pub passed: bool,
    /// The Agent needs sign-in: spawn and protocol passed, `session/new` was not completed.
    pub auth_required: bool,
    /// Why it failed, with the stderr tail.
    pub error: Option<String>,
    #[specta(type = specta_typescript::Number)]
    pub at_ms: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AgentSource {
    Registry {
        registry_id: String,
    },
    #[default]
    Custom,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct RegistryAgent {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub icon: Option<String>,
    pub website: Option<String>,
    /// `binary`, `npx` or `uvx`; `None` when nothing installs on this machine.
    pub install_method: Option<String>,
    pub installed_version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct AuthMethodInfo {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    /// `agent` (call Authenticate) or `terminal` (call OpenAuthTerminal).
    pub kind: String,
}

/// An MCP server in the MCP Library.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct McpServerDef {
    /// Stable id; empty on first save means "derive from name".
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub transport: McpTransport,
    /// Env vars (stdio) or headers (http) whose values live in the Keychain.
    #[serde(default)]
    pub secret_keys: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum McpTransport {
    Stdio {
        command: String,
        #[serde(default)]
        args: Vec<String>,
        #[serde(default)]
        env: std::collections::BTreeMap<String, String>,
    },
    Http {
        url: String,
        #[serde(default)]
        headers: std::collections::BTreeMap<String, String>,
    },
}

/// How often the Harness looks for Agent updates.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CheckEvery {
    Hourly,
    #[default]
    #[serde(rename = "every_6h")]
    Every6h,
    Daily,
    /// Only when asked (`CheckAgentUpdates`).
    Manual,
}

/// How found Agent updates are announced.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum UpdateNotify {
    /// A count on the Agents settings only.
    Badge,
    /// The count and a toast in the app.
    #[default]
    BadgeToast,
    /// The count, the toast and a system notification.
    System,
}

/// Which Agent updates install on their own after a check. Held Agents never update.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum AutoInstall {
    #[default]
    Off,
    /// Only updates with the same major.minor version.
    Patch,
    All,
}

/// The user's choices for Agent updates (`agent-settings.json`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct UpdatePrefs {
    #[serde(default)]
    pub check_every: CheckEvery,
    #[serde(default)]
    pub notify: UpdateNotify,
    #[serde(default)]
    pub auto_install: AutoInstall,
}

/// Where one Agent's update stands.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AgentUpdateState {
    Available,
    /// Queued until no Session of the Agent works (`sessions` still do).
    Waiting {
        sessions: u32,
    },
    /// `percent` is `None` when the size is not known (npx, uvx).
    Downloading {
        percent: Option<u8>,
    },
    /// The conformance check of the new version runs.
    Checking,
    /// Switched to `latest`. Running Sessions keep `current` until their Agent restarts.
    Updated,
    /// `latest` was not installed; the Agent stays on `current`. Not tried again on its own.
    Failed {
        error: String,
    },
}

/// An installed registry Agent with a newer version in the ACP Registry, or one just updated.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct AgentUpdate {
    pub agent_id: String,
    pub name: String,
    pub icon: Option<String>,
    /// The registry entry's website (or repository): where to read what changed.
    pub website: Option<String>,
    /// The installed version (for `Updated`: the version updated from).
    pub current: String,
    pub latest: String,
    /// Same major.minor as `current`.
    pub patch: bool,
    /// Held at `current`: never updated.
    pub held: bool,
    /// The user skipped `latest`.
    pub skipped: bool,
    /// The user chose "Later" for `latest`: no toast or dot until a newer version.
    pub later: bool,
    pub state: AgentUpdateState,
}

/// What the Harness knows about Agent updates.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct AgentUpdates {
    pub prefs: UpdatePrefs,
    /// When the ACP Registry was last checked; `None` before the first check.
    #[specta(type = Option<specta_typescript::Number>)]
    pub checked_ms: Option<i64>,
    /// A check runs now.
    pub checking: bool,
    /// Why the last check failed.
    pub error: Option<String>,
    pub updates: Vec<AgentUpdate>,
    /// Skipped versions per Agent id.
    pub skipped: std::collections::BTreeMap<String, Vec<String>>,
}

/// A setting from an Agent's option catalog (`agent-options.json`): one env var with a known meaning.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct AgentOptionDef {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub description: Option<String>,
    /// Heading the setting is shown under.
    pub group: String,
    /// The env var the value is set in.
    pub env: String,
    /// A key in the JSON object `env` holds (codex-acp's `CODEX_CONFIG`): options with the same
    /// `env` build one object, merged under a user's own row of that name. `None`: the value is
    /// the whole env var.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    pub kind: AgentOptionKind,
}

/// One choice of a select option.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct AgentOptionChoice {
    pub value: String,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AgentOptionKind {
    /// On sets the env var to `on`; off leaves it unset (the Agent's default).
    Switch { on: String },
    /// A whole number; `unit` labels it (e.g. `ms`). `min`/`max` bound it, both included.
    Number {
        #[serde(default)]
        unit: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        min: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        max: Option<u32>,
    },
    /// One of `options`; unset is the Agent's default.
    Select { options: Vec<AgentOptionChoice> },
}

/// An env var the user set for an Agent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct EnvVar {
    pub name: String,
    /// Empty for a secret: its value is in the Keychain.
    #[serde(default)]
    pub value: String,
    #[serde(default)]
    pub secret: bool,
    /// The Agent Account it applies to; `None`: all accounts.
    #[serde(default)]
    pub account: Option<String>,
}

/// An env row as the settings show it: secrets without their value.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct EnvVarView {
    pub name: String,
    /// Empty for a secret.
    pub value: String,
    pub secret: bool,
    /// A secret has a value in the Keychain (always true for other rows).
    pub has_value: bool,
    pub account: Option<String>,
}

/// A running Agent process.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct AgentProcessInfo {
    pub session_id: String,
    pub title: String,
    pub agent_id: String,
    /// A Turn runs or a permission request waits.
    pub working: bool,
    /// Started with another version, settings or env than a new start would get.
    pub stale: bool,
    /// The Agent version it runs.
    pub version: Option<String>,
}

/// One Agent's settings: its option catalog and values, and its env rows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct AgentSettingsInfo {
    pub agent_id: String,
    pub catalog: Vec<AgentOptionDef>,
    /// Option id -> value. A missing option uses the Agent's default.
    pub options: std::collections::BTreeMap<String, String>,
    pub env: Vec<EnvVarView>,
    /// Env of the Agent's launch spec (registry recipe or Custom Agent definition); user rows override it.
    pub spec_env: std::collections::BTreeMap<String, String>,
    /// Env the Harness sets for every Agent; a user row with the same name overrides it.
    pub harness_env: std::collections::BTreeMap<String, String>,
    /// This Agent's running processes.
    pub processes: Vec<AgentProcessInfo>,
}

/// Where an Agent Account keeps its config folder (sign-in, history, settings).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AccountHome {
    /// Nothing set: the Agent uses its own default folder (shared with its terminal CLI).
    #[default]
    Inherit,
    /// A folder the Harness makes: `<data dir>/agent-homes/<agent id>/<account id>/`.
    Managed,
    /// A folder the user chose (`~` is home).
    Folder { path: String },
    /// A kind a newer build stored: kept in the file as written, and a Session cannot start on it here.
    Unknown,
}

/// One named sign-in of an Agent with its own config folder and env (Agent Account).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct AgentAccount {
    /// Empty when adding: the core makes one from the name. `default` is the implicit account.
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub home: AccountHome,
}

/// A Folder Rule: a glob on a Session's source folder (`~` is home) that picks an Agent Account.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct AccountRule {
    pub glob: String,
    pub account_id: String,
}

/// What the Harness last saw of an account's sign-in, in its Sessions.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum AccountAuth {
    #[default]
    Unknown,
    Ready,
    NeedsSignIn,
}

/// An Agent Account as the settings show it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct AccountInfo {
    pub id: String,
    pub name: String,
    pub home: AccountHome,
    /// The config folder it uses: the managed or chosen one, or the Agent's own default (`Inherit`).
    pub home_path: Option<String>,
    /// Picked when no Folder Rule matches.
    pub is_default: bool,
    /// Not stored: the account an Agent has before the user adds one.
    pub implicit: bool,
    pub auth: AccountAuth,
    /// When `auth` was seen.
    #[specta(type = Option<specta_typescript::Number>)]
    pub auth_ms: Option<i64>,
    /// Unarchived Sessions on it.
    pub sessions: u32,
    /// Env rows set for this account only.
    pub env_rows: u32,
    /// Who the account is signed in as, read from the Agent's own config files; `None`: not known.
    #[serde(default)]
    pub identity: Option<AccountIdentity>,
}

/// The sign-in an Agent's config files name for an account. A hint next to the user's name for
/// it, never a secret: only names, no tokens or keys.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct AccountIdentity {
    #[serde(default)]
    pub email: Option<String>,
    /// The organization or team, when the Agent stores one.
    #[serde(default)]
    pub org: Option<String>,
    /// How it signs in, when known (e.g. "API key", "ChatGPT").
    #[serde(default)]
    pub method: Option<String>,
}

/// One Agent's accounts and Folder Rules.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct AgentAccountsInfo {
    pub agent_id: String,
    /// The env var that holds the Agent's config folder; `None`: accounts are env-only.
    pub home_env: Option<String>,
    /// The Agent's own config folder (`~/...`), used by `Inherit`.
    pub default_home: Option<String>,
    /// Never empty: with none stored, the implicit `default` account.
    pub accounts: Vec<AccountInfo>,
    pub rules: Vec<AccountRule>,
}
