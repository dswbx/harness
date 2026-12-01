//! The user's choices per Agent and for Agent updates (`agent-settings.json`), and the Harness's
//! own update state (`agent-state.json`). Every field has a default, so a file from an earlier
//! version loads as is; fields this build does not know are kept on save (`extra`), so a newer
//! build's data survives a run of this one.

use parking_lot::RwLock;
use std::collections::BTreeMap;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::api::UpdatePrefs;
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

/// One Agent's choices. Later fields (options, env, accounts) are added with `serde(default)`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AgentPrefs {
    /// Versions never offered or installed on their own.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub skipped_versions: Vec<String>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

impl AgentPrefs {
    fn is_empty(&self) -> bool {
        self.skipped_versions.is_empty() && self.extra.is_empty()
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

/// Both files, in memory; memory changes only once the save went through.
pub struct Prefs {
    settings_file: JsonFile<AgentSettingsFile>,
    state_file: JsonFile<AgentStateFile>,
    settings: RwLock<AgentSettingsFile>,
    state: RwLock<AgentStateFile>,
}

impl Prefs {
    pub fn open(data_dir: &Path) -> anyhow::Result<Self> {
        let settings_file = JsonFile::in_dir(data_dir, SETTINGS_FILE);
        let state_file = JsonFile::in_dir(data_dir, STATE_FILE);
        Ok(Self { settings: RwLock::new(settings_file.load_or_default()?), state: RwLock::new(state_file.load_or_default()?), settings_file, state_file })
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

    #[test]
    fn defaults_when_missing() {
        let d = tempfile::tempdir().unwrap();
        let p = Prefs::open(d.path()).unwrap();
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
        let p = Prefs::open(d.path()).unwrap();
        assert_eq!(p.update_prefs().check_every, CheckEvery::Daily);
        assert_eq!(p.update_prefs().notify, UpdateNotify::BadgeToast);
        assert_eq!(p.state().checked_ms, Some(5));
    }

    #[test]
    fn fields_of_a_newer_build_are_kept_on_save() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(
            d.path().join(SETTINGS_FILE),
            r#"{"v":1,"updates":{"check_every":"hourly"},"agents":{"a":{"skipped_versions":["2.0.0"],"env":[{"name":"X"}]}},"future":true}"#,
        )
        .unwrap();
        std::fs::write(d.path().join(STATE_FILE), r#"{"v":1,"auth":{"a":{}}}"#).unwrap();
        let p = Prefs::open(d.path()).unwrap();
        assert!(p.is_skipped("a", "2.0.0"));
        p.skip("a", "3.0.0", true).unwrap();
        p.edit_state(|s| s.checked_ms = Some(1)).unwrap();
        let read = |f: &str| serde_json::from_slice::<Value>(&std::fs::read(d.path().join(f)).unwrap()).unwrap();
        let settings = read(SETTINGS_FILE);
        assert_eq!(settings["agents"]["a"]["skipped_versions"], serde_json::json!(["2.0.0", "3.0.0"]));
        assert_eq!(settings["agents"]["a"]["env"][0]["name"], "X");
        assert_eq!(settings["future"], true);
        assert_eq!(settings["updates"]["check_every"], "hourly");
        let state = read(STATE_FILE);
        assert_eq!((state["checked_ms"].as_i64(), state["auth"].is_object()), (Some(1), true));
    }

    #[test]
    fn unskip_drops_an_empty_entry() {
        let d = tempfile::tempdir().unwrap();
        let p = Prefs::open(d.path()).unwrap();
        p.skip("a", "2.0.0", true).unwrap();
        assert_eq!(p.skipped()["a"], vec!["2.0.0"]);
        p.skip("a", "2.0.0", false).unwrap();
        assert!(p.settings().agents.is_empty());
    }

    #[test]
    fn a_corrupt_file_is_moved_aside() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join(SETTINGS_FILE), b"{nope").unwrap();
        let p = Prefs::open(d.path()).unwrap();
        assert_eq!(p.update_prefs(), UpdatePrefs::default());
        let moved =
            std::fs::read_dir(d.path()).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with("agent-settings.json.corrupt-")).count();
        assert_eq!(moved, 1);
        assert_eq!(crate::persist::take_problems(d.path()).len(), 1);
    }
}
