//! The user's choices per Agent and for Agent updates (`agent-settings.json`), and the Harness's
//! own update state (`agent-state.json`). Every field has a default, so a file from an earlier
//! version loads as is; fields this build does not know are kept on save (`extra`), so a newer
//! build's data survives a run of this one.

use parking_lot::{Mutex, RwLock};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::api::{
    AccountAuth, AccountHome, AccountIdentity, AccountInfo, AccountRule, AgentAccount, AgentAccountsInfo, AgentInfo, AgentOptionDef, AgentOptionKind,
    AgentSource, AutoInstall, CheckEvery, EnvVar, EnvVarView, UpdateNotify, UpdatePrefs,
};
use crate::library::Secrets;
use crate::persist::JsonFile;

pub const SETTINGS_FILE: &str = "agent-settings.json";
pub const STATE_FILE: &str = "agent-state.json";
const VERSION: u32 = 1;
/// The id of the account an Agent has before the user adds one (`Inherit`). Kept when renamed.
pub const DEFAULT_ACCOUNT: &str = "default";
/// Where managed account folders go: `<data dir>/agent-homes/<agent id>/<account id>/`.
pub const HOMES_DIR: &str = "agent-homes";

/// `agent-settings.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AgentSettingsFile {
    pub v: u32,
    pub updates: StoredUpdatePrefs,
    /// By Agent id. Kept when the Agent is removed, so a reinstall gets them back.
    pub agents: BTreeMap<String, AgentPrefs>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

impl Default for AgentSettingsFile {
    fn default() -> Self {
        Self { v: VERSION, updates: StoredUpdatePrefs::default(), agents: BTreeMap::new(), extra: BTreeMap::new() }
    }
}

/// A stored value of an enum a newer build may extend. A value this build does not know loads as
/// `T::fallback()` and is written back as it was, until it is set to another value; so one new
/// value does not make the whole file unreadable.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Lenient<T> {
    value: T,
    /// The value as written, when this build does not know it.
    unknown: Option<Value>,
}

/// How a [`Lenient`] value reads a value this build does not know.
pub trait Fallback: Sized {
    fn fallback() -> Self;
    /// Whether this value stands for one this build does not know.
    fn is_unknown(&self) -> bool {
        false
    }
}

impl Fallback for CheckEvery {
    fn fallback() -> Self {
        Self::default()
    }
}

impl Fallback for UpdateNotify {
    fn fallback() -> Self {
        Self::default()
    }
}

impl Fallback for AutoInstall {
    fn fallback() -> Self {
        Self::default()
    }
}

impl Fallback for AccountAuth {
    fn fallback() -> Self {
        Self::Unknown
    }
}

/// Never another kind of account: that would point the Agent at another folder.
impl Fallback for AccountHome {
    fn fallback() -> Self {
        Self::Unknown
    }
    fn is_unknown(&self) -> bool {
        *self == Self::Unknown
    }
}

impl<T: PartialEq> Lenient<T> {
    pub fn new(value: T) -> Self {
        Self { value, unknown: None }
    }

    pub fn get(&self) -> &T {
        &self.value
    }

    /// Sets `value`; a value this build does not know stays while `value` is what it reads as.
    pub fn set(&mut self, value: T) {
        if value != self.value {
            self.value = value;
            self.unknown = None;
        }
    }
}

impl<T: Serialize> Serialize for Lenient<T> {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match &self.unknown {
            Some(v) => v.serialize(s),
            None => self.value.serialize(s),
        }
    }
}

impl<'de, T: serde::de::DeserializeOwned + Fallback> Deserialize<'de> for Lenient<T> {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let raw = Value::deserialize(d)?;
        Ok(match serde_json::from_value::<T>(raw.clone()) {
            Ok(value) if !value.is_unknown() => Self { value, unknown: None },
            _ => Self { value: T::fallback(), unknown: Some(raw) },
        })
    }
}

/// The user's choices for Agent updates as stored (`UpdatePrefs`).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct StoredUpdatePrefs {
    pub check_every: Lenient<CheckEvery>,
    pub notify: Lenient<UpdateNotify>,
    pub auto_install: Lenient<AutoInstall>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

impl StoredUpdatePrefs {
    pub fn prefs(&self) -> UpdatePrefs {
        UpdatePrefs { check_every: *self.check_every.get(), notify: *self.notify.get(), auto_install: *self.auto_install.get() }
    }

    fn set(&mut self, prefs: UpdatePrefs) {
        self.check_every.set(prefs.check_every);
        self.notify.set(prefs.notify);
        self.auto_install.set(prefs.auto_install);
    }
}

/// One Agent's choices. Later fields (accounts) are added with `serde(default)`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AgentPrefs {
    /// Versions never offered or installed on their own.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub skipped_versions: Vec<String>,
    /// Catalog option id -> value. A missing option uses the Agent's default.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub options: BTreeMap<String, String>,
    /// Env rows, in the user's order.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub env: Vec<StoredEnvVar>,
    /// Agent Accounts, in the user's order. Empty: only the implicit `default` (`Inherit`).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub accounts: Vec<StoredAccount>,
    /// The account picked when no Folder Rule matches; `None` or unknown: the first.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_account: Option<String>,
    /// Folder Rules, first match wins.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub rules: Vec<StoredRule>,
    /// Ids of removed accounts: never given to a new account, so an archived Session of a removed
    /// account does not start on another one.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub removed_accounts: Vec<String>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

impl AgentPrefs {
    fn is_empty(&self) -> bool {
        self.skipped_versions.is_empty()
            && self.options.is_empty()
            && self.env.is_empty()
            && self.accounts.is_empty()
            && self.default_account.is_none()
            && self.rules.is_empty()
            && self.removed_accounts.is_empty()
            && self.extra.is_empty()
    }

    /// The stored accounts, or the implicit one.
    fn accounts(&self) -> Vec<StoredAccount> {
        if self.accounts.is_empty() { vec![StoredAccount::implicit()] } else { self.accounts.clone() }
    }

    fn default_id(&self) -> String {
        let accounts = self.accounts();
        self.default_account.clone().filter(|d| accounts.iter().any(|a| &a.id == d)).unwrap_or_else(|| accounts[0].id.clone())
    }
}

/// An Agent Account as stored.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct StoredAccount {
    pub id: String,
    pub name: String,
    pub home: Lenient<AccountHome>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

impl StoredAccount {
    fn implicit() -> Self {
        Self { id: DEFAULT_ACCOUNT.to_owned(), name: "Default".to_owned(), home: Lenient::new(AccountHome::Inherit), extra: BTreeMap::new() }
    }
}

/// A Folder Rule as stored.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct StoredRule {
    pub glob: String,
    pub account_id: String,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

/// An account's sign-in as last seen in a Session.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AuthSeen {
    pub state: Lenient<AccountAuth>,
    pub at_ms: i64,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

/// An env row as stored: a secret's value is in the Keychain, never here.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct StoredEnvVar {
    pub name: String,
    pub value: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub secret: bool,
    /// `None`: all accounts.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

/// User env for one Agent launch, by precedence (later wins); see `acp::launch`.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Layers {
    /// Catalog options, then env rows for all accounts.
    pub agent: Vec<(String, String)>,
    /// The Session's account: its folder var, then its env rows.
    pub account: Vec<(String, String)>,
    /// Set by the caller: the check's HOME, an auth method's env.
    pub overrides: Vec<(String, String)>,
    /// Names that hold a JSON object built from catalog options: a later value of the name that
    /// is a JSON object is merged over it (its keys win), not put in its place. A secret row of
    /// the name turns merging off for it, so its value never mixes with plain ones (the sign-in
    /// script reads a secret from the Keychain by name and writes plain values as they are).
    pub merge_json: BTreeSet<String>,
    /// Names whose final value came from the Keychain -> their Keychain key, so a script can read
    /// them at run time instead of holding the value.
    pub secrets: BTreeMap<String, String>,
}

impl Layers {
    fn put(layer: &mut Vec<(String, String)>, secrets: &mut BTreeMap<String, String>, name: &str, value: String, key: Option<String>) {
        layer.push((name.to_owned(), value));
        match key {
            Some(k) => secrets.insert(name.to_owned(), k),
            None => secrets.remove(name),
        };
    }
}

/// The JSON value a catalog option with a `key` puts in its object: a number for numbers, `on`
/// as JSON for switches (`"false"` is `false`), else the string.
fn json_value(kind: &AgentOptionKind, v: &str) -> Value {
    match kind {
        AgentOptionKind::Number { .. } => v.parse::<u64>().map(Value::from).unwrap_or_else(|_| Value::from(v)),
        AgentOptionKind::Switch { .. } => serde_json::from_str(v).unwrap_or_else(|_| Value::from(v)),
        AgentOptionKind::Select { .. } => Value::from(v),
    }
}

/// Keychain key of a secret env row: `<agent id>/<account id or *>/<NAME>`.
pub fn secret_key(agent_id: &str, account: Option<&str>, name: &str) -> String {
    format!("{agent_id}/{}/{name}", account.unwrap_or("*"))
}

/// An env var name the shell accepts: `[A-Za-z_][A-Za-z0-9_]*`.
pub fn valid_env_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_') && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn registry_id(spec: &AgentInfo) -> Option<&str> {
    match &spec.source {
        AgentSource::Registry { registry_id } => Some(registry_id),
        AgentSource::Custom => None,
    }
}

/// The env var that holds `spec`'s config folder (registry Agents only).
pub fn home_env_of(spec: &AgentInfo) -> Option<&'static str> {
    registry_id(spec).and_then(crate::agent_quirks::home_env)
}

/// `spec`'s own config folder, `~/...` (registry Agents only).
pub fn default_home_of(spec: &AgentInfo) -> Option<&'static str> {
    registry_id(spec).and_then(crate::agent_quirks::default_home)
}

/// Who `acc` of `spec` is signed in as, from the Agent's own files in the folder its launch uses:
/// the account's folder, or for `Inherit` the host's value of the folder var (the Agent inherits
/// it) or the Agent's default. Reads files: run on the blocking pool.
pub fn account_identity(spec: &AgentInfo, acc: &AccountInfo) -> Option<AccountIdentity> {
    let var = home_env_of(spec)?;
    let user_home = PathBuf::from(std::env::var_os("HOME")?);
    let folder = match &acc.home {
        AccountHome::Inherit => std::env::var_os(var).filter(|v| !v.is_empty()).map(PathBuf::from),
        _ => Some(PathBuf::from(acc.home_path.as_deref()?)),
    };
    crate::agent_quirks::account_identity(registry_id(spec)?, folder.as_deref(), &user_home)
}

/// The error for an account whose `home` kind this build does not know.
fn unknown_home(name: &str) -> anyhow::Error {
    crate::error::invalid(format!("The account {name} was set up by a newer version of Harness; update Harness to use it"))
}

/// An id safe in a path and a Keychain key: lowercase letters, digits and `-`.
fn valid_account_id(id: &str) -> bool {
    !id.is_empty() && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn same_folder(a: &Path, b: &Path) -> bool {
    let norm = |p: &Path| PathBuf::from(p.display().to_string().trim_end_matches('/'));
    norm(a) == norm(b)
}

/// Whether Folder Rule `glob` (`~` is home) matches `folder`. Both sides are also tried by their
/// real path: the folder, and the glob's fixed leading folder (`/tmp/**` on macOS is
/// `/private/tmp/**`; Session folders are stored by their real path). `dir/**` also matches `dir`.
/// On macOS and Windows letter case is ignored, as the volumes do (`~/Work/**` matches `~/work`).
pub fn rule_matches(glob: &str, folder: &Path) -> bool {
    rule_matches_case(glob, folder, cfg!(any(target_os = "macos", target_os = "windows")))
}

fn rule_matches_case(glob: &str, folder: &Path, ignore_case: bool) -> bool {
    let pattern = crate::permissions::expand_home(glob.trim()).display().to_string();
    let inside = pattern.ends_with("/**");
    let folders: Vec<PathBuf> = [Some(folder.to_owned()), std::fs::canonicalize(folder).ok()].into_iter().flatten().collect();
    let resolved = crate::permissions::resolved_glob(&pattern);
    [pattern.clone(), resolved].iter().any(|p| {
        let Ok(g) = globset::GlobBuilder::new(p).literal_separator(true).case_insensitive(ignore_case).build() else { return false };
        let m = g.compile_matcher();
        folders.iter().any(|f| m.is_match(f) || (inside && m.is_match(f.join("_"))))
    })
}

/// The option catalog of `spec` (registry Agents only).
pub fn catalog_of(spec: &AgentInfo) -> Vec<AgentOptionDef> {
    match &spec.source {
        AgentSource::Registry { registry_id } => crate::agent_quirks::catalog(registry_id),
        AgentSource::Custom => Vec::new(),
    }
}

/// `agent-state.json`: what the Harness noted, not what the user chose.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AgentStateFile {
    pub v: u32,
    /// When the ACP Registry was last checked for updates.
    pub checked_ms: Option<i64>,
    /// Agent id -> the version the user put off ("Later").
    pub later: BTreeMap<String, String>,
    /// Agent id -> the version whose update failed; not tried again on its own.
    pub failed: BTreeMap<String, String>,
    /// Agent id -> account id -> its sign-in as last seen in a Session.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub auth: BTreeMap<String, BTreeMap<String, AuthSeen>>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

impl Default for AgentStateFile {
    fn default() -> Self {
        Self { v: VERSION, checked_ms: None, later: BTreeMap::new(), failed: BTreeMap::new(), auth: BTreeMap::new(), extra: BTreeMap::new() }
    }
}

/// Both files, in memory; memory changes only once the save went through. Secret env values live
/// in `secrets` (the Keychain); its calls can wait on the system, so callers run them on the
/// blocking pool.
pub struct Prefs {
    settings_file: JsonFile<AgentSettingsFile>,
    state_file: JsonFile<AgentStateFile>,
    settings: RwLock<AgentSettingsFile>,
    state: RwLock<AgentStateFile>,
    secrets: Box<dyn Secrets>,
    /// Serializes env saves, whose Keychain calls run outside the `settings` lock.
    env_lock: Mutex<()>,
    data_dir: PathBuf,
}

impl Prefs {
    pub fn open(data_dir: &Path, secrets: Box<dyn Secrets>) -> anyhow::Result<Self> {
        let settings_file = JsonFile::in_dir(data_dir, SETTINGS_FILE);
        let state_file = JsonFile::in_dir(data_dir, STATE_FILE);
        Ok(Self {
            settings: RwLock::new(settings_file.load_or_default()?),
            state: RwLock::new(state_file.load_or_default()?),
            settings_file,
            state_file,
            secrets,
            env_lock: Mutex::new(()),
            data_dir: data_dir.to_owned(),
        })
    }

    fn agent(&self, agent_id: &str) -> AgentPrefs {
        self.settings.read().agents.get(agent_id).cloned().unwrap_or_default()
    }

    /// The user's env for launching `spec` on `account` (`None`: no account layer, the Agent's own
    /// folder). Reads secrets from the Keychain and makes a managed folder: run on the blocking
    /// pool. A secret that cannot be read is left out with a warning. Errors when `account` is gone.
    pub fn layers(&self, spec: &AgentInfo, account: Option<&str>) -> anyhow::Result<Layers> {
        let p = self.agent(&spec.id);
        let mut l = Layers::default();
        // Options with a `key` build one JSON object per env var, put where its first option is.
        let mut objects: Vec<(String, serde_json::Map<String, Value>)> = Vec::new();
        for def in catalog_of(spec) {
            let Some(v) = p.options.get(&def.id) else { continue };
            let Some(key) = &def.key else {
                Layers::put(&mut l.agent, &mut l.secrets, &def.env, v.clone(), None);
                continue;
            };
            let i = match objects.iter().position(|(env, _)| env == &def.env) {
                Some(i) => i,
                None => {
                    objects.push((def.env.clone(), serde_json::Map::new()));
                    objects.len() - 1
                }
            };
            objects[i].1.insert(key.clone(), json_value(&def.kind, v));
        }
        for (env, obj) in objects {
            l.merge_json.insert(env.clone());
            Layers::put(&mut l.agent, &mut l.secrets, &env, Value::Object(obj).to_string(), None);
        }
        for row in p.env.iter().filter(|r| r.account.is_none()) {
            if !row.secret {
                Layers::put(&mut l.agent, &mut l.secrets, &row.name, row.value.clone(), None);
                continue;
            }
            let key = secret_key(&spec.id, None, &row.name);
            match self.secrets.get(&key) {
                Ok(Some(v)) => {
                    l.merge_json.remove(&row.name);
                    Layers::put(&mut l.agent, &mut l.secrets, &row.name, v, Some(key))
                }
                Ok(None) => tracing::warn!("agent env {key}: no value in the Keychain; left out"),
                Err(e) => tracing::warn!("agent env {key}: {e:#}; left out"),
            }
        }
        let Some(id) = account else { return Ok(l) };
        let acc = p.accounts().into_iter().find(|a| a.id == id).ok_or_else(|| crate::error::invalid("This Session's account was removed"))?;
        if let (Some(var), Some(folder)) = (home_env_of(spec), self.home_folder(spec, &acc)?) {
            std::fs::create_dir_all(&folder).map_err(|e| anyhow::anyhow!("account folder {}: {e}", folder.display()))?;
            Layers::put(&mut l.account, &mut l.secrets, var, folder.display().to_string(), None);
        }
        for row in p.env.iter().filter(|r| r.account.as_deref() == Some(id)) {
            if !row.secret {
                Layers::put(&mut l.account, &mut l.secrets, &row.name, row.value.clone(), None);
                continue;
            }
            let key = secret_key(&spec.id, Some(id), &row.name);
            match self.secrets.get(&key) {
                Ok(Some(v)) => {
                    l.merge_json.remove(&row.name);
                    Layers::put(&mut l.account, &mut l.secrets, &row.name, v, Some(key))
                }
                Ok(None) => tracing::warn!("agent env {key}: no value in the Keychain; left out"),
                Err(e) => tracing::warn!("agent env {key}: {e:#}; left out"),
            }
        }
        Ok(l)
    }

    /// The folder `acc` sets in the Agent's folder var; `None` for `Inherit`.
    fn home_folder(&self, spec: &AgentInfo, acc: &StoredAccount) -> anyhow::Result<Option<PathBuf>> {
        Ok(match acc.home.get() {
            AccountHome::Inherit => None,
            AccountHome::Managed => {
                let safe = |s: &str| !s.is_empty() && s != ".." && s != "." && !s.contains('/');
                anyhow::ensure!(valid_account_id(&acc.id) && safe(&spec.id), "bad account id {:?}", acc.id);
                Some(self.data_dir.join(HOMES_DIR).join(&spec.id).join(&acc.id))
            }
            AccountHome::Folder { path } => {
                let folder = crate::permissions::expand_home(path);
                anyhow::ensure!(folder.is_absolute(), crate::error::invalid(format!("the account folder {path:?} is not an absolute path")));
                Some(folder)
            }
            AccountHome::Unknown => return Err(unknown_home(&acc.name)),
        })
    }

    /// The Agent's accounts (the implicit one when none is stored).
    pub fn accounts(&self, agent_id: &str) -> Vec<StoredAccount> {
        self.agent(agent_id).accounts()
    }

    /// The account a new Session of `agent_id` in `folder` gets: the first Folder Rule that
    /// matches, else the default account.
    pub fn resolve(&self, agent_id: &str, folder: Option<&Path>) -> String {
        let p = self.agent(agent_id);
        let accounts = p.accounts();
        folder
            .and_then(|f| p.rules.iter().find(|r| accounts.iter().any(|a| a.id == r.account_id) && rule_matches(&r.glob, f)))
            .map(|r| r.account_id.clone())
            .unwrap_or_else(|| p.default_id())
    }

    /// Errors unless `agent_id` has account `id` and this build can use it.
    pub fn check_account(&self, agent_id: &str, id: &str) -> anyhow::Result<()> {
        let acc = self.accounts(agent_id).into_iter().find(|a| a.id == id).ok_or_else(|| crate::error::not_found(format!("no account {id}")))?;
        anyhow::ensure!(!acc.home.get().is_unknown(), unknown_home(&acc.name));
        Ok(())
    }

    /// Adds or changes an account; returns its id. A folder equal to the Agent's own is `Inherit`.
    pub fn save_account(&self, spec: &AgentInfo, account: AgentAccount) -> anyhow::Result<String> {
        let name = account.name.trim().to_owned();
        if name.is_empty() {
            return Err(crate::error::invalid("an account needs a name"));
        }
        let home = match account.home {
            AccountHome::Folder { path } if path.trim().is_empty() => return Err(crate::error::invalid("pick a folder for the account")),
            AccountHome::Folder { path } => {
                let folder = crate::permissions::expand_home(path.trim());
                if !folder.is_absolute() {
                    return Err(crate::error::invalid(format!("the account folder must be a full path (/... or ~/...), not {:?}", path.trim())));
                }
                let own = default_home_of(spec).map(crate::permissions::expand_home);
                if own.is_some_and(|own| same_folder(&own, &folder)) {
                    AccountHome::Inherit
                } else {
                    AccountHome::Folder { path: path.trim().trim_end_matches('/').to_owned() }
                }
            }
            h => h,
        };
        if home.is_unknown() && account.id.is_empty() {
            return Err(crate::error::invalid("pick a folder for the account"));
        }
        if home != AccountHome::Inherit && !home.is_unknown() && home_env_of(spec).is_none() {
            return Err(crate::error::invalid(format!("{} has no known config folder: its accounts can only set env vars", spec.name)));
        }
        // Decided on the accounts as they are in the edit, so a removal meanwhile is not undone.
        self.try_edit_settings(|s| {
            let p = s.agents.entry(spec.id.clone()).or_default();
            let accounts = p.accounts();
            let id = if account.id.is_empty() {
                let base = crate::git::slug(&name);
                let base = if base == "session" && !name.to_lowercase().starts_with("session") { "account".to_owned() } else { base };
                (1..)
                    .map(|n| if n == 1 { base.clone() } else { format!("{base}-{n}") })
                    .find(|c| c != DEFAULT_ACCOUNT && !accounts.iter().any(|a| &a.id == c) && !p.removed_accounts.contains(c))
                    .unwrap_or(base)
            } else {
                let old = accounts.iter().find(|a| a.id == account.id).ok_or_else(|| crate::error::not_found(format!("no account {}", account.id)))?;
                // Only an account that has the unknown kind keeps it (a rename); it is never chosen.
                anyhow::ensure!(!home.is_unknown() || old.home.get().is_unknown(), crate::error::invalid("pick a folder for the account"));
                account.id
            };
            if p.accounts.is_empty() {
                p.accounts = accounts;
            }
            match p.accounts.iter_mut().find(|a| a.id == id) {
                Some(a) => {
                    a.name = name;
                    a.home.set(home);
                }
                None => p.accounts.push(StoredAccount { id: id.clone(), name, home: Lenient::new(home), extra: BTreeMap::new() }),
            }
            Ok(id)
        })
    }

    /// Removes an account with its Folder Rules and env rows (and their Keychain entries). The
    /// caller checks that no Session uses it. Run on the blocking pool.
    pub fn remove_account(&self, agent_id: &str, id: &str) -> anyhow::Result<()> {
        let _env = self.env_lock.lock();
        let p = self.agent(agent_id);
        let accounts = p.accounts();
        anyhow::ensure!(accounts.iter().any(|a| a.id == id), crate::error::not_found(format!("no account {id}")));
        if accounts.len() == 1 {
            return Err(crate::error::invalid("an Agent keeps at least one account"));
        }
        let gone: Vec<String> =
            p.env.iter().filter(|r| r.secret && r.account.as_deref() == Some(id)).map(|r| secret_key(agent_id, Some(id), &r.name)).collect();
        self.edit_settings(|s| {
            let p = s.agents.entry(agent_id.to_owned()).or_default();
            if p.accounts.is_empty() {
                p.accounts = accounts;
            }
            p.accounts.retain(|a| a.id != id);
            if !p.removed_accounts.iter().any(|r| r == id) {
                p.removed_accounts.push(id.to_owned());
            }
            p.rules.retain(|r| r.account_id != id);
            p.env.retain(|r| r.account.as_deref() != Some(id));
            if p.default_account.as_deref() == Some(id) {
                p.default_account = None;
            }
        })?;
        if let Err(e) = self.edit_state(|st| {
            if let Some(a) = st.auth.get_mut(agent_id) {
                a.remove(id);
            }
            st.auth.retain(|_, a| !a.is_empty());
        }) {
            tracing::warn!("agent state: {e:#}");
        }
        for key in gone {
            if let Err(e) = self.secrets.delete(&key) {
                tracing::warn!("agent env {key}: could not delete the Keychain entry: {e:#}");
            }
        }
        Ok(())
    }

    pub fn set_default_account(&self, agent_id: &str, id: &str) -> anyhow::Result<()> {
        self.check_account(agent_id, id)?;
        self.edit_settings(|s| s.agents.entry(agent_id.to_owned()).or_default().default_account = Some(id.to_owned()))
    }

    /// Replaces the Folder Rules. Each glob must parse and name a known account.
    pub fn set_rules(&self, agent_id: &str, rules: Vec<AccountRule>) -> anyhow::Result<()> {
        let accounts = self.accounts(agent_id);
        for r in &rules {
            let pattern = crate::permissions::expand_home(r.glob.trim()).display().to_string();
            if r.glob.trim().is_empty() {
                return Err(crate::error::invalid("a folder rule needs a pattern"));
            }
            if let Err(e) = globset::GlobBuilder::new(&pattern).literal_separator(true).build() {
                return Err(crate::error::invalid(format!("{}: {e}", r.glob)));
            }
            if !accounts.iter().any(|a| a.id == r.account_id) {
                return Err(crate::error::not_found(format!("no account {}", r.account_id)));
            }
        }
        let old = self.agent(agent_id).rules;
        let rules = rules
            .into_iter()
            .map(|r| {
                let glob = r.glob.trim().to_owned();
                let extra = old.iter().find(|o| o.glob == glob && o.account_id == r.account_id).map(|o| o.extra.clone()).unwrap_or_default();
                StoredRule { glob, account_id: r.account_id, extra }
            })
            .collect();
        self.edit_settings(|s| s.agents.entry(agent_id.to_owned()).or_default().rules = rules)
    }

    /// Notes an account's sign-in as seen in a Session. Returns whether it changed; only a change
    /// is written. A Session with no account (from before accounts) notes nothing: it uses the
    /// Agent's own folder, which may not be the folder of any account.
    pub fn note_auth(&self, agent_id: &str, account: Option<&str>, state: AccountAuth) -> anyhow::Result<bool> {
        let Some(id) = account.map(str::to_owned) else { return Ok(false) };
        if self.state.read().auth.get(agent_id).and_then(|a| a.get(&id)).is_some_and(|s| *s.state.get() == state) {
            return Ok(false);
        }
        self.edit_state(|st| {
            let seen = st.auth.entry(agent_id.to_owned()).or_default().entry(id).or_default();
            seen.state.set(state);
            seen.at_ms = crate::log::now_ms();
        })?;
        Ok(true)
    }

    /// `spec`'s accounts and Folder Rules for the settings. `sessions`: account id -> unarchived Sessions.
    pub fn accounts_info(&self, spec: &AgentInfo, sessions: &BTreeMap<String, u32>) -> AgentAccountsInfo {
        let p = self.agent(&spec.id);
        let default = p.default_id();
        let auth = self.state.read().auth.get(&spec.id).cloned().unwrap_or_default();
        let accounts = p
            .accounts()
            .into_iter()
            .map(|a| {
                let seen = auth.get(&a.id);
                let home_path = match a.home.get() {
                    AccountHome::Inherit => default_home_of(spec).map(str::to_owned),
                    _ => self.home_folder(spec, &a).ok().flatten().map(|f| f.display().to_string()),
                };
                AccountInfo {
                    is_default: a.id == default,
                    implicit: p.accounts.is_empty(),
                    auth: seen.map(|s| *s.state.get()).unwrap_or_default(),
                    auth_ms: seen.map(|s| s.at_ms),
                    sessions: sessions.get(&a.id).copied().unwrap_or(0),
                    env_rows: u32::try_from(p.env.iter().filter(|r| r.account.as_deref() == Some(a.id.as_str())).count()).unwrap_or(u32::MAX),
                    home_path,
                    id: a.id,
                    name: a.name,
                    home: a.home.get().clone(),
                    identity: None,
                }
            })
            .collect();
        AgentAccountsInfo {
            agent_id: spec.id.clone(),
            home_env: home_env_of(spec).map(str::to_owned),
            default_home: default_home_of(spec).map(str::to_owned),
            accounts,
            rules: p.rules.into_iter().map(|r| AccountRule { glob: r.glob, account_id: r.account_id }).collect(),
        }
    }

    /// Option values and env rows of an Agent, secrets without values. Reads the Keychain (whether a
    /// secret has a value): run on the blocking pool.
    pub fn view(&self, agent_id: &str) -> (BTreeMap<String, String>, Vec<EnvVarView>) {
        let p = self.agent(agent_id);
        let env = p
            .env
            .iter()
            .map(|r| EnvVarView {
                name: r.name.clone(),
                value: if r.secret { String::new() } else { r.value.clone() },
                secret: r.secret,
                has_value: !r.secret || self.secrets.get(&secret_key(agent_id, r.account.as_deref(), &r.name)).ok().flatten().is_some(),
                account: r.account.clone(),
            })
            .collect();
        (p.options, env)
    }

    /// Sets (or with `None` clears) catalog options of `spec`. Unknown ids and bad values are refused.
    pub fn set_options(&self, spec: &AgentInfo, values: BTreeMap<String, Option<String>>) -> anyhow::Result<()> {
        let catalog = catalog_of(spec);
        for (id, value) in &values {
            let def = catalog.iter().find(|d| &d.id == id).ok_or_else(|| crate::error::invalid(format!("{} has no setting {id}", spec.name)))?;
            let Some(v) = value else { continue };
            let ok = match &def.kind {
                AgentOptionKind::Switch { on } => v == on,
                AgentOptionKind::Number { min, max, .. } => {
                    !v.is_empty()
                        && v.bytes().all(|b| b.is_ascii_digit())
                        && v.parse::<u64>().is_ok_and(|n| min.is_none_or(|m| n >= u64::from(m)) && max.is_none_or(|m| n <= u64::from(m)))
                }
                AgentOptionKind::Select { options } => options.iter().any(|c| &c.value == v),
            };
            if !ok {
                return Err(crate::error::invalid(format!("{}: {v:?} is not a valid value", def.label)));
            }
        }
        self.edit_settings(|s| {
            let p = s.agents.entry(spec.id.clone()).or_default();
            for (id, value) in values {
                match value {
                    Some(v) => p.options.insert(id, v),
                    None => p.options.remove(&id),
                };
            }
        })
    }

    /// Replaces the env rows of an Agent. `secrets` (`"<account or *>/<NAME>"` -> value) go to the
    /// Keychain; a secret row without one keeps its stored value. Keychain entries of secret rows
    /// that are gone (or no longer secret) are deleted after the save. Run on the blocking pool.
    pub fn set_env(&self, agent_id: &str, env: Vec<EnvVar>, mut secrets: BTreeMap<String, String>) -> anyhow::Result<()> {
        let _env = self.env_lock.lock();
        let accounts = self.accounts(agent_id);
        let mut seen = BTreeSet::new();
        for r in &env {
            if !valid_env_name(&r.name) {
                return Err(crate::error::invalid(format!("{:?} is not a valid env var name", r.name)));
            }
            if r.name == "PATH" {
                return Err(crate::error::invalid("PATH cannot be set: the Harness sets it for its toolchain"));
            }
            if let Some(a) = &r.account
                && !accounts.iter().any(|x| &x.id == a)
            {
                return Err(crate::error::not_found(format!("no account {a}")));
            }
            if !seen.insert((r.account.clone(), r.name.clone())) {
                return Err(crate::error::invalid(format!("{} is set twice", r.name)));
            }
        }
        let scoped = |account: &Option<String>, name: &str| format!("{}/{name}", account.as_deref().unwrap_or("*"));
        let secret_rows: BTreeSet<String> = env.iter().filter(|r| r.secret).map(|r| scoped(&r.account, &r.name)).collect();
        if let Some(stray) = secrets.keys().find(|k| !secret_rows.contains(*k)) {
            return Err(crate::error::invalid(format!("{stray} is not a secret row")));
        }
        let old = self.agent(agent_id).env;
        let rows: Vec<StoredEnvVar> = env
            .into_iter()
            .map(|r| {
                let extra = old.iter().find(|o| o.name == r.name && o.account == r.account).map(|o| o.extra.clone()).unwrap_or_default();
                StoredEnvVar { value: if r.secret { String::new() } else { r.value }, name: r.name, secret: r.secret, account: r.account, extra }
            })
            .collect();
        for r in rows.iter().filter(|r| r.secret) {
            if let Some(v) = secrets.remove(&scoped(&r.account, &r.name)).filter(|v| !v.is_empty()) {
                self.secrets.set(&secret_key(agent_id, r.account.as_deref(), &r.name), &v)?;
            }
        }
        let gone: Vec<String> = old
            .iter()
            .filter(|o| o.secret && !secret_rows.contains(&scoped(&o.account, &o.name)))
            .map(|o| secret_key(agent_id, o.account.as_deref(), &o.name))
            .collect();
        self.edit_settings(|s| s.agents.entry(agent_id.to_owned()).or_default().env = rows)?;
        for key in gone {
            if let Err(e) = self.secrets.delete(&key) {
                tracing::warn!("agent env {key}: could not delete the Keychain entry: {e:#}");
            }
        }
        Ok(())
    }

    pub fn settings(&self) -> AgentSettingsFile {
        self.settings.read().clone()
    }

    pub fn state(&self) -> AgentStateFile {
        self.state.read().clone()
    }

    pub fn update_prefs(&self) -> UpdatePrefs {
        self.settings.read().updates.prefs()
    }

    /// Skipped versions of every Agent that has some.
    pub fn skipped(&self) -> BTreeMap<String, Vec<String>> {
        self.settings.read().agents.iter().filter(|(_, p)| !p.skipped_versions.is_empty()).map(|(id, p)| (id.clone(), p.skipped_versions.clone())).collect()
    }

    pub fn is_skipped(&self, agent_id: &str, version: &str) -> bool {
        self.settings.read().agents.get(agent_id).is_some_and(|p| p.skipped_versions.iter().any(|v| v == version))
    }

    pub fn edit_settings(&self, f: impl FnOnce(&mut AgentSettingsFile)) -> anyhow::Result<()> {
        self.try_edit_settings(|s| {
            f(s);
            Ok(())
        })
    }

    /// [`Self::edit_settings`] with an edit that can refuse: nothing is saved then.
    fn try_edit_settings<R>(&self, f: impl FnOnce(&mut AgentSettingsFile) -> anyhow::Result<R>) -> anyhow::Result<R> {
        let mut cur = self.settings.write();
        let mut next = cur.clone();
        let r = f(&mut next)?;
        next.agents.retain(|_, p| !p.is_empty());
        if next != *cur {
            self.settings_file.save(&next)?;
            *cur = next;
        }
        Ok(r)
    }

    pub fn edit_state(&self, f: impl FnOnce(&mut AgentStateFile)) -> anyhow::Result<()> {
        let mut cur = self.state.write();
        let mut next = cur.clone();
        f(&mut next);
        if next != *cur {
            self.state_file.save(&next)?;
            *cur = next;
        }
        Ok(())
    }

    pub fn set_update_prefs(&self, prefs: UpdatePrefs) -> anyhow::Result<()> {
        self.edit_settings(|s| s.updates.set(prefs))
    }

    pub fn skip(&self, agent_id: &str, version: &str, skip: bool) -> anyhow::Result<()> {
        self.edit_settings(|s| {
            let p = s.agents.entry(agent_id.to_owned()).or_default();
            p.skipped_versions.retain(|v| v != version);
            if skip {
                p.skipped_versions.push(version.to_owned());
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::{AutoInstall, CheckEvery, UpdateNotify};
    use crate::library::MemorySecrets;

    fn open(dir: &Path) -> Prefs {
        Prefs::open(dir, Box::new(MemorySecrets::default())).unwrap()
    }

    #[test]
    fn defaults_when_missing() {
        let d = tempfile::tempdir().unwrap();
        let p = open(d.path());
        assert_eq!(p.update_prefs(), UpdatePrefs { check_every: CheckEvery::Every6h, notify: UpdateNotify::BadgeToast, auto_install: AutoInstall::Off });
        assert_eq!(p.state().checked_ms, None);
        assert!(p.skipped().is_empty());
        assert!(!d.path().join(SETTINGS_FILE).exists(), "nothing written until something changes");
    }

    #[test]
    fn a_file_with_only_update_prefs_loads() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join(SETTINGS_FILE), r#"{"updates":{"check_every":"daily"}}"#).unwrap();
        std::fs::write(d.path().join(STATE_FILE), r#"{"checked_ms":5}"#).unwrap();
        let p = open(d.path());
        assert_eq!(p.update_prefs().check_every, CheckEvery::Daily);
        assert_eq!(p.update_prefs().notify, UpdateNotify::BadgeToast);
        assert_eq!(p.state().checked_ms, Some(5));
    }

    #[test]
    fn fields_of_a_newer_build_are_kept_on_save() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(
            d.path().join(SETTINGS_FILE),
            r#"{"v":1,"updates":{"check_every":"hourly"},"agents":{"a":{"skipped_versions":["2.0.0"],"accounts":[{"id":"w"}],"env":[{"name":"X","value":"1","scope":"s"}]}},"future":true}"#,
        )
        .unwrap();
        std::fs::write(d.path().join(STATE_FILE), r#"{"v":1,"auth":{"a":{}}}"#).unwrap();
        let p = open(d.path());
        assert!(p.is_skipped("a", "2.0.0"));
        p.skip("a", "3.0.0", true).unwrap();
        p.edit_state(|s| s.checked_ms = Some(1)).unwrap();
        let read = |f: &str| serde_json::from_slice::<Value>(&std::fs::read(d.path().join(f)).unwrap()).unwrap();
        let settings = read(SETTINGS_FILE);
        assert_eq!(settings["agents"]["a"]["skipped_versions"], serde_json::json!(["2.0.0", "3.0.0"]));
        assert_eq!(settings["agents"]["a"]["accounts"][0]["id"], "w");
        assert_eq!(settings["agents"]["a"]["env"][0], serde_json::json!({ "name": "X", "value": "1", "scope": "s" }));
        assert_eq!(settings["future"], true);
        assert_eq!(settings["updates"]["check_every"], "hourly");
        let state = read(STATE_FILE);
        assert_eq!((state["checked_ms"].as_i64(), state["auth"].is_object()), (Some(1), true));
    }

    #[test]
    fn unskip_drops_an_empty_entry() {
        let d = tempfile::tempdir().unwrap();
        let p = open(d.path());
        p.skip("a", "2.0.0", true).unwrap();
        assert_eq!(p.skipped()["a"], vec!["2.0.0"]);
        p.skip("a", "2.0.0", false).unwrap();
        assert!(p.settings().agents.is_empty());
    }

    #[test]
    fn a_corrupt_file_is_moved_aside() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join(SETTINGS_FILE), b"{nope").unwrap();
        let p = open(d.path());
        assert_eq!(p.update_prefs(), UpdatePrefs::default());
        let moved =
            std::fs::read_dir(d.path()).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with("agent-settings.json.corrupt-")).count();
        assert_eq!(moved, 1);
        assert_eq!(crate::persist::take_problems(d.path()).len(), 1);
    }

    fn spec(id: &str, registry: Option<&str>) -> AgentInfo {
        AgentInfo {
            id: id.into(),
            name: "A".into(),
            command: "a".into(),
            args: vec![],
            env: Default::default(),
            source: registry.map_or(AgentSource::Custom, |r| AgentSource::Registry { registry_id: r.into() }),
            version: None,
            icon: None,
            install: Default::default(),
        }
    }

    fn row(name: &str, value: &str, secret: bool) -> EnvVar {
        EnvVar { name: name.into(), value: value.into(), secret, account: None }
    }

    #[test]
    fn a_phase_2_settings_file_loads_with_no_options_or_env() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(
            d.path().join(SETTINGS_FILE),
            r#"{"v":1,"updates":{"check_every":"daily","notify":"badge","auto_install":"patch"},"agents":{"a":{"skipped_versions":["2.0.0"]}}}"#,
        )
        .unwrap();
        let p = open(d.path());
        assert!(p.is_skipped("a", "2.0.0"));
        let (options, env) = p.view("a");
        assert!(options.is_empty() && env.is_empty());
        assert_eq!(p.layers(&spec("a", Some("claude-acp")), None).unwrap(), Layers::default());
    }

    #[test]
    fn layers_put_options_then_rows_and_read_secrets() {
        let d = tempfile::tempdir().unwrap();
        let p = open(d.path());
        let a = spec("a", Some("claude-acp"));
        p.set_options(&a, [("max_output_tokens".to_owned(), Some("4000".to_owned())), ("agent_teams".to_owned(), Some("1".to_owned()))].into()).unwrap();
        // A row with an option's env name comes after the option, so it wins.
        let env = vec![row("CLAUDE_CODE_MAX_OUTPUT_TOKENS", "8000", false), row("TOKEN", "", true), row("MISSING", "", true)];
        p.set_env("a", env, [("*/TOKEN".to_owned(), "s3cret".to_owned())].into()).unwrap();
        let l = p.layers(&a, None).unwrap();
        let names: Vec<_> = l.agent.iter().map(|(k, v)| format!("{k}={v}")).collect();
        assert_eq!(
            names,
            ["CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1", "CLAUDE_CODE_MAX_OUTPUT_TOKENS=4000", "CLAUDE_CODE_MAX_OUTPUT_TOKENS=8000", "TOKEN=s3cret"],
            "a secret with no value is left out"
        );
        assert_eq!(l.secrets, BTreeMap::from([("TOKEN".to_owned(), "a/*/TOKEN".to_owned())]));
        // A Custom Agent has no catalog: its options are ignored, its rows apply.
        assert_eq!(p.layers(&spec("a", None), None).unwrap().agent.len(), 2);
    }

    #[test]
    fn options_with_a_key_build_one_json_var_and_values_are_checked() {
        let d = tempfile::tempdir().unwrap();
        let p = open(d.path());
        let a = spec("a", Some("codex-acp"));
        let set = |id: &str, v: &str| p.set_options(&a, [(id.to_owned(), Some(v.to_owned()))].into());
        set("auto_compact_tokens", "200000").unwrap();
        set("web_search", "live").unwrap();
        assert!(set("web_search", "loud").is_err(), "not one of the choices");
        assert!(set("auto_compact_tokens", "10").is_err(), "below min");
        let l = p.layers(&a, None).unwrap();
        assert_eq!(l.agent.len(), 1);
        assert_eq!(l.agent[0].0, "CODEX_CONFIG");
        assert_eq!(
            serde_json::from_str::<Value>(&l.agent[0].1).unwrap(),
            serde_json::json!({ "model_auto_compact_token_limit": 200000, "web_search": "live" })
        );
        assert!(l.merge_json.contains("CODEX_CONFIG"));
        // A secret row of the name: no merging, so a secret never mixes with plain values.
        p.set_env("a", vec![row("CODEX_CONFIG", "", true)], [("*/CODEX_CONFIG".to_owned(), r#"{"k":"s3cret"}"#.to_owned())].into()).unwrap();
        let l = p.layers(&a, None).unwrap();
        assert!(!l.merge_json.contains("CODEX_CONFIG"));
        assert_eq!(crate::acp::launch(&a, "/p", &l).env["CODEX_CONFIG"], r#"{"k":"s3cret"}"#);
        let c = spec("c", Some("claude-acp"));
        assert!(p.set_options(&c, [("auto_compact_percent".to_owned(), Some("101".to_owned()))].into()).is_err(), "above max");
        p.set_options(&c, [("auto_compact_percent".to_owned(), Some("80".to_owned()))].into()).unwrap();
    }

    #[test]
    fn secrets_stay_out_of_the_file_and_leave_the_keychain_with_their_row() {
        let d = tempfile::tempdir().unwrap();
        let p = open(d.path());
        p.set_env("a", vec![row("TOKEN", "ignored", true)], [("*/TOKEN".to_owned(), "s3cret".to_owned())].into()).unwrap();
        let file = std::fs::read_to_string(d.path().join(SETTINGS_FILE)).unwrap();
        assert!(!file.contains("s3cret") && !file.contains("ignored"), "{file}");
        assert_eq!(p.view("a").1, vec![EnvVarView { name: "TOKEN".into(), value: String::new(), secret: true, has_value: true, account: None }]);
        // Saved again without a value: the stored one stays.
        p.set_env("a", vec![row("TOKEN", "", true), row("OTHER", "x", false)], BTreeMap::new()).unwrap();
        assert_eq!(p.secrets.get("a/*/TOKEN").unwrap().as_deref(), Some("s3cret"));
        // No longer secret: the Keychain entry goes.
        p.set_env("a", vec![row("TOKEN", "plain", false)], BTreeMap::new()).unwrap();
        assert_eq!(p.secrets.get("a/*/TOKEN").unwrap(), None);
        assert_eq!(p.layers(&spec("a", None), None).unwrap().agent, vec![("TOKEN".to_owned(), "plain".to_owned())]);
    }

    #[test]
    fn bad_env_and_options_are_refused() {
        let d = tempfile::tempdir().unwrap();
        let p = open(d.path());
        for bad in [vec![row("1X", "", false)], vec![row("PATH", "/x", false)], vec![row("A-B", "", false)], vec![row("X", "1", false), row("X", "2", false)]] {
            assert!(p.set_env("a", bad, BTreeMap::new()).is_err());
        }
        assert!(p.set_env("a", vec![row("X", "1", false)], [("*/X".to_owned(), "v".to_owned())].into()).is_err(), "a secret for a plain row");
        let a = spec("a", Some("claude-acp"));
        assert!(p.set_options(&a, [("nope".to_owned(), Some("1".to_owned()))].into()).is_err());
        assert!(p.set_options(&a, [("max_output_tokens".to_owned(), Some("-1".to_owned()))].into()).is_err());
        assert!(p.set_options(&a, [("agent_teams".to_owned(), Some("yes".to_owned()))].into()).is_err());
        assert!(p.set_options(&spec("a", None), [("agent_teams".to_owned(), Some("1".to_owned()))].into()).is_err(), "Custom Agents have no catalog");
        assert!(!d.path().join(SETTINGS_FILE).exists());
        // Clearing an option drops it.
        p.set_options(&a, [("agent_teams".to_owned(), Some("1".to_owned()))].into()).unwrap();
        p.set_options(&a, [("agent_teams".to_owned(), None)].into()).unwrap();
        assert!(p.settings().agents.is_empty());
    }

    fn account(id: &str, name: &str, home: AccountHome) -> AgentAccount {
        AgentAccount { id: id.into(), name: name.into(), home }
    }

    #[test]
    fn an_agent_has_the_implicit_account_until_one_is_added() {
        let d = tempfile::tempdir().unwrap();
        let p = open(d.path());
        let a = spec("a", Some("claude-acp"));
        let ids = |p: &Prefs| p.accounts("a").into_iter().map(|a| (a.id, a.name)).collect::<Vec<_>>();
        assert_eq!(ids(&p), [("default".to_owned(), "Default".to_owned())]);
        assert_eq!(p.resolve("a", None), "default");
        assert!(!d.path().join(SETTINGS_FILE).exists());
        let id = p.save_account(&a, account("", "Work Stuff", AccountHome::Managed)).unwrap();
        assert_eq!(id, "work-stuff");
        // The implicit one is kept next to the new one; a name that slugs to `default` gets another id.
        assert_eq!(p.save_account(&a, account("", "Default", AccountHome::Managed)).unwrap(), "default-2");
        assert_eq!(ids(&p).iter().map(|(i, _)| i.as_str()).collect::<Vec<_>>(), ["default", "work-stuff", "default-2"]);
        // Renaming the implicit one keeps its id.
        p.save_account(&a, account("default", "Personal", AccountHome::Inherit)).unwrap();
        assert_eq!(ids(&p)[0], ("default".to_owned(), "Personal".to_owned()));
        assert!(p.save_account(&a, account("nope", "X", AccountHome::Inherit)).is_err(), "an unknown id is not added");
        assert!(p.save_account(&a, account("", " ", AccountHome::Inherit)).is_err());
        // Agents with no known folder var get env-only accounts.
        let custom = spec("c", None);
        assert!(p.save_account(&custom, account("", "W", AccountHome::Managed)).is_err());
        assert_eq!(p.save_account(&custom, account("", "W", AccountHome::Inherit)).unwrap(), "w");
    }

    #[test]
    fn a_folder_equal_to_the_agents_own_is_stored_as_inherit() {
        let d = tempfile::tempdir().unwrap();
        let p = open(d.path());
        let a = spec("a", Some("claude-acp"));
        let own = crate::agent_quirks::default_home("claude-acp").unwrap();
        for path in [own.to_owned(), format!("{own}/"), crate::permissions::expand_home(own).display().to_string()] {
            let id = p.save_account(&a, account("", "Mine", AccountHome::Folder { path })).unwrap();
            assert_eq!(p.accounts("a").into_iter().find(|x| x.id == id).unwrap().home.get(), &AccountHome::Inherit);
            p.remove_account("a", &id).unwrap();
        }
        let id = p.save_account(&a, account("", "Other", AccountHome::Folder { path: "~/elsewhere/".into() })).unwrap();
        assert_eq!(p.accounts("a").into_iter().find(|x| x.id == id).unwrap().home.get(), &AccountHome::Folder { path: "~/elsewhere".into() });
    }

    #[test]
    fn the_account_layer_sets_the_folder_var_then_the_accounts_rows() {
        let d = tempfile::tempdir().unwrap();
        let p = open(d.path());
        let a = spec("a", Some("claude-acp"));
        let var = crate::agent_quirks::home_env("claude-acp").unwrap();
        let work = p.save_account(&a, account("", "Work", AccountHome::Managed)).unwrap();
        let env = vec![
            row("SHARED", "all", false),
            EnvVar { name: "SHARED".into(), value: "work".into(), secret: false, account: Some(work.clone()) },
            EnvVar { name: "KEY".into(), value: String::new(), secret: true, account: Some(work.clone()) },
        ];
        p.set_env("a", env, [(format!("{work}/KEY"), "k".to_owned())].into()).unwrap();
        let home = d.path().join(HOMES_DIR).join("a").join(&work);
        let l = p.layers(&a, Some(&work)).unwrap();
        assert_eq!(l.agent, [("SHARED".to_owned(), "all".to_owned())]);
        assert_eq!(l.account, [(var.to_owned(), home.display().to_string()), ("SHARED".to_owned(), "work".to_owned()), ("KEY".to_owned(), "k".to_owned())]);
        assert!(home.is_dir(), "a managed folder is made on first use");
        assert_eq!(l.secrets.get("KEY").map(String::as_str), Some("a/work/KEY"));
        // No account (an older Session) and the implicit `Inherit` one set no folder var.
        let launch = |l: &Layers| crate::acp::launch(&a, "/p", l);
        for acc in [None, Some("default")] {
            let l = p.layers(&a, acc).unwrap();
            assert!(!launch(&l).env.contains_key(var), "{acc:?}");
            assert!(l.account.is_empty());
        }
        assert!(p.layers(&a, Some("gone")).unwrap_err().to_string().contains("account was removed"));
        // Env rows must name a known account.
        assert!(p.set_env("a", vec![EnvVar { name: "X".into(), value: "1".into(), secret: false, account: Some("gone".into()) }], BTreeMap::new()).is_err());
    }

    #[test]
    fn a_rule_through_a_symlink_matches_the_real_folder_and_back() {
        let d = tempfile::tempdir().unwrap();
        let real = d.path().join("real");
        std::fs::create_dir_all(real.join("proj")).unwrap();
        let link = d.path().join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        // A rule written with the link matches the folder stored by its real path, and the other way round.
        assert!(rule_matches(&format!("{}/**", link.display()), &real.join("proj")));
        assert!(rule_matches(&format!("{}/**", real.display()), &link.join("proj")));
        assert!(rule_matches(&format!("{}/pro?", link.display()), &real.join("proj")));
        assert!(!rule_matches(&format!("{}/other/**", link.display()), &real.join("proj")));
        assert_eq!(crate::permissions::resolved_glob("relative/**"), "relative/**");
    }

    #[test]
    fn a_rule_through_a_symlink_to_a_folder_with_glob_characters_matches() {
        let d = tempfile::tempdir().unwrap();
        let real = d.path().join("we[ir]d");
        std::fs::create_dir_all(real.join("proj")).unwrap();
        let link = d.path().join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        assert!(rule_matches(&format!("{}/**", link.display()), &real.join("proj")));
        // Not read as a class: `weid` is another folder.
        std::fs::create_dir_all(d.path().join("weid/proj")).unwrap();
        assert!(!rule_matches(&format!("{}/**", link.display()), &d.path().join("weid/proj")));
    }

    #[test]
    fn a_rule_ignores_letter_case_only_where_the_volume_does() {
        let d = tempfile::tempdir().unwrap();
        let folder = d.path().join("work/proj");
        std::fs::create_dir_all(&folder).unwrap();
        let rule = format!("{}/Work/**", d.path().display());
        assert!(rule_matches_case(&rule, &folder, true));
        assert!(!rule_matches_case(&rule, &folder, false));
        #[cfg(target_os = "linux")]
        assert!(!rule_matches(&rule, &folder), "case-sensitive on Linux");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_rule_with_other_letter_case_matches_the_folder_on_macos() {
        let d = tempfile::tempdir().unwrap();
        let folder = d.path().join("work/proj");
        std::fs::create_dir_all(&folder).unwrap();
        assert!(rule_matches(&format!("{}/Work/**", d.path().display()), &folder));
        // Through a symlink as well (`/var` is `/private/var`).
        let real = std::fs::canonicalize(&folder).unwrap();
        assert!(rule_matches(&format!("{}/Work/**", d.path().display()), &real));
    }

    #[test]
    fn a_rule_through_a_symlink_matches_below_a_folder_that_does_not_exist_yet() {
        let d = tempfile::tempdir().unwrap();
        // The physical path: a Session's folder is stored that way, and the temp folder itself is
        // behind a symlink on macOS.
        let real = std::fs::canonicalize(d.path()).unwrap().join("real");
        std::fs::create_dir_all(&real).unwrap();
        let link = d.path().join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        // The rule's fixed folder `link/later` does not exist: its existing part is still resolved.
        assert!(rule_matches(&format!("{}/later/**", link.display()), &real.join("later/proj")));
        assert!(!rule_matches(&format!("{}/later/**", link.display()), &real.join("other/proj")));
    }

    #[test]
    fn update_prefs_a_newer_build_wrote_load_and_are_kept_until_changed() {
        let d = tempfile::tempdir().unwrap();
        let file = serde_json::json!({
            "v": 1,
            "updates": { "check_every": "weekly", "notify": "pager", "auto_install": "nightly", "quiet": true },
            "agents": { "a": {
                "accounts": [{ "id": "default", "name": "D" }, { "id": "work", "name": "Work", "home": { "type": "managed" } }],
                "rules": [{ "glob": "/made-up/**", "account_id": "work" }],
                "env": [{ "name": "X", "value": "1", "account": "work" }],
            } },
        });
        std::fs::write(d.path().join(SETTINGS_FILE), serde_json::to_vec(&file).unwrap()).unwrap();
        let p = open(d.path());
        assert_eq!(p.update_prefs(), UpdatePrefs::default());
        assert_eq!(p.accounts("a").len(), 2, "the rest of the file loads");
        assert_eq!(p.resolve("a", Some(Path::new("/made-up/x"))), "work");
        assert!(crate::persist::take_problems(d.path()).is_empty(), "the file is not moved aside");
        // Another change saves the file: the unknown values stay. A changed value replaces one.
        p.save_account(&spec("a", Some("claude-acp")), account("", "Side", AccountHome::Managed)).unwrap();
        p.set_update_prefs(UpdatePrefs { notify: UpdateNotify::System, ..p.update_prefs() }).unwrap();
        let saved: Value = serde_json::from_slice(&std::fs::read(d.path().join(SETTINGS_FILE)).unwrap()).unwrap();
        assert_eq!(saved["updates"], serde_json::json!({ "check_every": "weekly", "notify": "system", "auto_install": "nightly", "quiet": true }));
        assert_eq!(saved["agents"]["a"]["accounts"].as_array().unwrap().len(), 3);
        assert_eq!(saved["agents"]["a"]["rules"][0]["account_id"], "work");
        assert_eq!(saved["agents"]["a"]["env"][0]["name"], "X");
        let p = open(d.path());
        assert_eq!(p.update_prefs().notify, UpdateNotify::System);
        assert_eq!(p.accounts("a").len(), 3);
    }

    #[test]
    fn an_account_of_a_kind_a_newer_build_wrote_is_kept_and_not_used() {
        let d = tempfile::tempdir().unwrap();
        let cloud = serde_json::json!({ "type": "cloud", "bucket": "made-up" });
        let file = serde_json::json!({ "agents": { "a": {
            "accounts": [
                { "id": "default", "name": "D", "home": { "type": "inherit" } },
                { "id": "cloud", "name": "Cloud", "home": cloud },
                { "id": "broken", "name": "Broken", "home": { "type": "folder" } },
            ],
            "default_account": "cloud",
            "env": [{ "name": "X", "value": "1", "account": "cloud" }],
        } } });
        std::fs::write(d.path().join(SETTINGS_FILE), serde_json::to_vec(&file).unwrap()).unwrap();
        let p = open(d.path());
        let a = spec("a", Some("claude-acp"));
        let info = p.accounts_info(&a, &BTreeMap::new());
        let shown: Vec<_> = info.accounts.iter().map(|x| (x.id.as_str(), x.home.clone(), x.home_path.is_some())).collect();
        assert_eq!(shown, [("default", AccountHome::Inherit, true), ("cloud", AccountHome::Unknown, false), ("broken", AccountHome::Unknown, false)]);
        // Never started as another kind of account (another folder).
        for id in ["cloud", "broken"] {
            assert!(p.layers(&a, Some(id)).unwrap_err().to_string().contains("newer version"), "{id}");
            assert!(p.check_account("a", id).unwrap_err().to_string().contains("newer version"), "{id}");
        }
        // A rename keeps the kind as written; a new account or another account cannot take it.
        p.save_account(&a, account("cloud", "Cloud 2", AccountHome::Unknown)).unwrap();
        assert!(p.save_account(&a, account("", "New", AccountHome::Unknown)).is_err());
        assert!(p.save_account(&a, account("default", "D", AccountHome::Unknown)).is_err());
        let read = || serde_json::from_slice::<Value>(&std::fs::read(d.path().join(SETTINGS_FILE)).unwrap()).unwrap();
        let saved = read();
        assert_eq!(saved["agents"]["a"]["accounts"][1], serde_json::json!({ "id": "cloud", "name": "Cloud 2", "home": cloud }));
        assert_eq!(saved["agents"]["a"]["accounts"][2]["home"], serde_json::json!({ "type": "folder" }));
        assert_eq!(saved["agents"]["a"]["default_account"], "cloud");
        assert_eq!(saved["agents"]["a"]["env"][0]["account"], "cloud");
        // Choosing a kind this build knows replaces it.
        p.save_account(&a, account("cloud", "Cloud 2", AccountHome::Managed)).unwrap();
        assert_eq!(read()["agents"]["a"]["accounts"][1]["home"], serde_json::json!({ "type": "managed" }));
        assert!(p.layers(&a, Some("cloud")).is_ok());
    }

    #[test]
    fn a_sign_in_state_a_newer_build_wrote_loads_and_is_kept() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join(STATE_FILE), r#"{"v":1,"checked_ms":5,"auth":{"a":{"default":{"state":"expired","at_ms":3}}}}"#).unwrap();
        let p = open(d.path());
        assert_eq!(p.state().checked_ms, Some(5), "the rest of the file loads");
        let info = p.accounts_info(&spec("a", Some("claude-acp")), &BTreeMap::new());
        assert_eq!(info.accounts[0].auth, AccountAuth::Unknown);
        p.edit_state(|s| s.checked_ms = Some(6)).unwrap();
        let read = || serde_json::from_slice::<Value>(&std::fs::read(d.path().join(STATE_FILE)).unwrap()).unwrap();
        assert_eq!(read()["auth"]["a"]["default"]["state"], "expired");
        assert!(p.note_auth("a", Some("default"), AccountAuth::Ready).unwrap());
        assert_eq!(read()["auth"]["a"]["default"]["state"], "ready");
    }

    #[test]
    fn rules_pick_the_first_match_else_the_default() {
        let d = tempfile::tempdir().unwrap();
        let p = open(d.path());
        let a = spec("a", Some("claude-acp"));
        let work = p.save_account(&a, account("", "Work", AccountHome::Managed)).unwrap();
        let oss = p.save_account(&a, account("", "Oss", AccountHome::Managed)).unwrap();
        let root = d.path().join("w");
        std::fs::create_dir_all(root.join("x/oss")).unwrap();
        let rules = vec![
            AccountRule { glob: format!("{}/x/oss/**", root.display()), account_id: oss.clone() },
            AccountRule { glob: format!("{}/**", root.display()), account_id: work.clone() },
        ];
        p.set_rules("a", rules).unwrap();
        assert_eq!(p.resolve("a", Some(&root.join("x/oss"))), oss, "`dir/**` matches `dir` itself");
        assert_eq!(p.resolve("a", Some(&root.join("x"))), work);
        assert_eq!(p.resolve("a", Some(&root)), work);
        assert_eq!(p.resolve("a", Some(Path::new("/elsewhere"))), "default");
        p.set_default_account("a", &oss).unwrap();
        assert_eq!(p.resolve("a", Some(Path::new("/elsewhere"))), oss);
        assert!(p.set_rules("a", vec![AccountRule { glob: "a/[".into(), account_id: work.clone() }]).is_err());
        assert!(p.set_rules("a", vec![AccountRule { glob: "/x/**".into(), account_id: "nope".into() }]).is_err());
        // Removing an account drops its rules, rows and default.
        p.remove_account("a", &oss).unwrap();
        assert_eq!(p.resolve("a", Some(&root.join("x/oss"))), work);
        assert_eq!(p.resolve("a", None), "default");
        p.remove_account("a", "default").unwrap();
        assert!(p.remove_account("a", &work).is_err(), "the last account stays");
    }

    #[test]
    fn auth_is_noted_only_on_change() {
        let d = tempfile::tempdir().unwrap();
        let p = open(d.path());
        assert!(p.note_auth("a", Some("default"), AccountAuth::NeedsSignIn).unwrap());
        assert!(!p.note_auth("a", Some("default"), AccountAuth::NeedsSignIn).unwrap());
        assert_eq!(p.state().auth["a"]["default"].state.get(), &AccountAuth::NeedsSignIn);
        assert!(p.note_auth("a", Some("default"), AccountAuth::Ready).unwrap());
        let info = p.accounts_info(&spec("a", Some("claude-acp")), &BTreeMap::new());
        assert_eq!((info.accounts[0].auth, info.accounts[0].implicit, info.home_env.is_some()), (AccountAuth::Ready, true, true));
    }

    #[test]
    fn a_session_without_an_account_notes_no_sign_in() {
        let d = tempfile::tempdir().unwrap();
        let p = open(d.path());
        assert!(!p.note_auth("a", None, AccountAuth::NeedsSignIn).unwrap());
        assert!(p.state().auth.is_empty());
        assert!(!d.path().join(STATE_FILE).exists());
        let info = p.accounts_info(&spec("a", Some("claude-acp")), &BTreeMap::new());
        assert_eq!(info.accounts[0].auth, AccountAuth::default());
    }

    #[test]
    fn an_account_folder_must_be_a_full_path() {
        let d = tempfile::tempdir().unwrap();
        let p = open(d.path());
        let a = spec("a", Some("claude-acp"));
        for bad in ["relative/dir", "./x", "~someone/x", "~x"] {
            let e = p.save_account(&a, account("", "W", AccountHome::Folder { path: bad.into() })).unwrap_err();
            assert!(e.to_string().contains("full path"), "{bad}: {e}");
        }
        assert!(p.settings().agents.is_empty(), "nothing saved");
        let abs = d.path().join("w").display().to_string();
        let id = p.save_account(&a, account("", "W", AccountHome::Folder { path: abs.clone() })).unwrap();
        assert_eq!(p.layers(&a, Some(&id)).unwrap().account[0].1, abs);
        p.save_account(&a, account("", "H", AccountHome::Folder { path: "~/elsewhere".into() })).unwrap();
        // A relative folder an older build stored is refused at launch, not used against the cwd.
        std::fs::write(
            d.path().join(SETTINGS_FILE),
            r#"{"agents":{"a":{"accounts":[{"id":"default","name":"D","home":{"type":"inherit"}},{"id":"rel","name":"R","home":{"type":"folder","path":"rel/dir"}}]}}}"#,
        )
        .unwrap();
        let p = open(d.path());
        assert!(p.layers(&a, Some("rel")).unwrap_err().to_string().contains("not an absolute path"));
    }

    #[test]
    fn a_removed_account_id_is_not_given_out_again() {
        let d = tempfile::tempdir().unwrap();
        // A file from before `removed_accounts` loads.
        std::fs::write(d.path().join(SETTINGS_FILE), r#"{"agents":{"a":{"accounts":[{"id":"default","name":"D"},{"id":"work","name":"Work"}]}}}"#).unwrap();
        let p = open(d.path());
        let a = spec("a", Some("claude-acp"));
        p.remove_account("a", "work").unwrap();
        assert_eq!(p.save_account(&a, account("", "Work", AccountHome::Managed)).unwrap(), "work-2");
        // Kept on disk across a restart.
        let p = open(d.path());
        assert_eq!(p.settings().agents["a"].removed_accounts, ["work"]);
        assert_eq!(p.save_account(&a, account("", "Work", AccountHome::Managed)).unwrap(), "work-3");
        assert!(
            p.layers(&a, Some("work")).unwrap_err().to_string().contains("account was removed"),
            "an old Session of `work` does not start on another account"
        );
    }
}
