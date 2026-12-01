//! The user's choices per Agent and for Agent updates (`agent-settings.json`), and the Harness's
//! own update state (`agent-state.json`). Every field has a default, so a file from an earlier
//! version loads as is; fields this build does not know are kept on save (`extra`), so a newer
//! build's data survives a run of this one.

use parking_lot::{Mutex, RwLock};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::api::{AgentInfo, AgentOptionDef, AgentOptionKind, AgentSource, EnvVar, EnvVarView, UpdatePrefs};
use crate::library::Secrets;
use crate::persist::JsonFile;

pub const SETTINGS_FILE: &str = "agent-settings.json";
pub const STATE_FILE: &str = "agent-state.json";
const VERSION: u32 = 1;

/// `agent-settings.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AgentSettingsFile {
    pub v: u32,
    pub updates: UpdatePrefs,
    /// By Agent id. Kept when the Agent is removed, so a reinstall gets them back.
    pub agents: BTreeMap<String, AgentPrefs>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

impl Default for AgentSettingsFile {
    fn default() -> Self {
        Self { v: VERSION, updates: UpdatePrefs::default(), agents: BTreeMap::new(), extra: BTreeMap::new() }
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
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

impl AgentPrefs {
    fn is_empty(&self) -> bool {
        self.skipped_versions.is_empty() && self.options.is_empty() && self.env.is_empty() && self.extra.is_empty()
    }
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
    /// The Session's account: its folder var, then its env rows (none yet: accounts come later).
    pub account: Vec<(String, String)>,
    /// Set by the caller: the check's HOME, an auth method's env.
    pub overrides: Vec<(String, String)>,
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

/// Keychain key of a secret env row: `<agent id>/<account id or *>/<NAME>`.
pub fn secret_key(agent_id: &str, account: Option<&str>, name: &str) -> String {
    format!("{agent_id}/{}/{name}", account.unwrap_or("*"))
}

/// An env var name the shell accepts: `[A-Za-z_][A-Za-z0-9_]*`.
pub fn valid_env_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_') && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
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
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

impl Default for AgentStateFile {
    fn default() -> Self {
        Self { v: VERSION, checked_ms: None, later: BTreeMap::new(), failed: BTreeMap::new(), extra: BTreeMap::new() }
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
        })
    }

    fn agent(&self, agent_id: &str) -> AgentPrefs {
        self.settings.read().agents.get(agent_id).cloned().unwrap_or_default()
    }

    /// The user's env for launching `spec` (`account`: phase 4, unused yet). Reads secrets from the
    /// Keychain: run on the blocking pool. A secret that cannot be read is left out with a warning.
    pub fn layers(&self, spec: &AgentInfo, _account: Option<&str>) -> Layers {
        let p = self.agent(&spec.id);
        let mut l = Layers::default();
        for def in catalog_of(spec) {
            if let Some(v) = p.options.get(&def.id) {
                Layers::put(&mut l.agent, &mut l.secrets, &def.env, v.clone(), None);
            }
        }
        for row in p.env.iter().filter(|r| r.account.is_none()) {
            if !row.secret {
                Layers::put(&mut l.agent, &mut l.secrets, &row.name, row.value.clone(), None);
                continue;
            }
            let key = secret_key(&spec.id, None, &row.name);
            match self.secrets.get(&key) {
                Ok(Some(v)) => Layers::put(&mut l.agent, &mut l.secrets, &row.name, v, Some(key)),
                Ok(None) => tracing::warn!("agent env {key}: no value in the Keychain; left out"),
                Err(e) => tracing::warn!("agent env {key}: {e:#}; left out"),
            }
        }
        l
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
                AgentOptionKind::Number { .. } => !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit()),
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
        let mut seen = BTreeSet::new();
        for r in &env {
            if !valid_env_name(&r.name) {
                return Err(crate::error::invalid(format!("{:?} is not a valid env var name", r.name)));
            }
            if r.name == "PATH" {
                return Err(crate::error::invalid("PATH cannot be set: the Harness sets it for its toolchain"));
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
        self.settings.read().updates
    }

    /// Skipped versions of every Agent that has some.
    pub fn skipped(&self) -> BTreeMap<String, Vec<String>> {
        self.settings.read().agents.iter().filter(|(_, p)| !p.skipped_versions.is_empty()).map(|(id, p)| (id.clone(), p.skipped_versions.clone())).collect()
    }

    pub fn is_skipped(&self, agent_id: &str, version: &str) -> bool {
        self.settings.read().agents.get(agent_id).is_some_and(|p| p.skipped_versions.iter().any(|v| v == version))
    }

    pub fn edit_settings(&self, f: impl FnOnce(&mut AgentSettingsFile)) -> anyhow::Result<()> {
        let mut cur = self.settings.write();
        let mut next = cur.clone();
        f(&mut next);
        next.agents.retain(|_, p| !p.is_empty());
        if next != *cur {
            self.settings_file.save(&next)?;
            *cur = next;
        }
        Ok(())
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
        self.edit_settings(|s| s.updates = prefs)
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
        assert_eq!(p.layers(&spec("a", Some("claude-acp")), None), Layers::default());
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
        let l = p.layers(&a, None);
        let names: Vec<_> = l.agent.iter().map(|(k, v)| format!("{k}={v}")).collect();
        assert_eq!(
            names,
            ["CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1", "CLAUDE_CODE_MAX_OUTPUT_TOKENS=4000", "CLAUDE_CODE_MAX_OUTPUT_TOKENS=8000", "TOKEN=s3cret"],
            "a secret with no value is left out"
        );
        assert_eq!(l.secrets, BTreeMap::from([("TOKEN".to_owned(), "a/*/TOKEN".to_owned())]));
        // A Custom Agent has no catalog: its options are ignored, its rows apply.
        assert_eq!(p.layers(&spec("a", None), None).agent.len(), 2);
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
        assert_eq!(p.layers(&spec("a", None), None).agent, vec![("TOKEN".to_owned(), "plain".to_owned())]);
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
}
