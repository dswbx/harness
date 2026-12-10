//! Linear (ADR 0044): issues by key and search over Linear's GraphQL API with a personal API key,
//! cached for all Sessions. The key comes from `LINEAR_API_KEY`, else the Keychain; never from JSON.

mod client;
mod issues;

use parking_lot::Mutex;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::json;

use crate::api::{AppSettingKey, LinearIssue, LinearIssueEntry, LinearKeySource, LinearSettings, LinearStatus, LinearTeam, LinearWorkspace};
use crate::library::Secrets;

pub(crate) use issues::{cap_description, issue_key};

/// The Keychain account of the key (service `Keychain::LINEAR`).
const ACCOUNT: &str = "api-key";
const ENV: &str = "LINEAR_API_KEY";
/// How long the user, workspace and teams are kept.
const ME_TTL: Duration = Duration::from_secs(10 * 60);

/// Who the key belongs to.
#[derive(Clone)]
struct Me {
    user: String,
    workspace: LinearWorkspace,
    teams: Vec<LinearTeam>,
}

pub struct Linear {
    data_dir: PathBuf,
    secrets: Arc<dyn Secrets>,
    /// `LINEAR_API_KEY` when the app started.
    env_key: Option<String>,
    /// The Keychain key once read (`None`: not read yet). Dropped when the key is set or cleared.
    stored: Mutex<Option<Option<String>>>,
    issues: issues::Issues,
    /// `me` of the current key; a failure is not kept.
    me: Mutex<Option<(Instant, Me)>>,
}

impl Linear {
    pub fn new(data_dir: PathBuf, secrets: Box<dyn Secrets>) -> Self {
        let env_key = std::env::var(ENV).ok().map(|k| k.trim().to_owned()).filter(|k| !k.is_empty());
        Self::with_parts(data_dir, secrets.into(), env_key, issues::Issues::default())
    }

    fn with_parts(data_dir: PathBuf, secrets: Arc<dyn Secrets>, env_key: Option<String>, issues: issues::Issues) -> Self {
        Self { data_dir, secrets, env_key, stored: Default::default(), issues, me: Default::default() }
    }

    /// `linear.json`; missing or unreadable: the defaults.
    pub fn settings(&self) -> LinearSettings {
        crate::app_settings::load(&self.data_dir, AppSettingKey::Linear).and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default()
    }

    /// The API key and where it comes from: `LINEAR_API_KEY` wins over the Keychain.
    async fn key(&self) -> anyhow::Result<Option<(String, LinearKeySource)>> {
        if let Some(k) = &self.env_key {
            return Ok(Some((k.clone(), LinearKeySource::Env)));
        }
        let cached = self.stored.lock().clone();
        let stored = match cached {
            Some(k) => k,
            None => {
                let secrets = self.secrets.clone();
                let k = tokio::task::spawn_blocking(move || secrets.get(ACCOUNT)).await.map_err(|e| anyhow::anyhow!("keychain task: {e}"))??;
                let k = k.map(|k| k.trim().to_owned()).filter(|k| !k.is_empty());
                *self.stored.lock() = Some(k.clone());
                k
            }
        };
        Ok(stored.map(|k| (k, LinearKeySource::Keychain)))
    }

    /// The API key; `AuthRequired` without one.
    async fn require_key(&self) -> anyhow::Result<String> {
        self.key().await?.map(|(k, _)| k).ok_or_else(|| crate::error::auth_required("Linear: not connected"))
    }

    /// Whether a key is set (it may still be rejected).
    pub async fn has_key(&self) -> bool {
        matches!(self.key().await, Ok(Some(_)))
    }

    /// The connection: asks Linear who the key belongs to (cached for 10 min unless `refresh`).
    pub async fn status(&self, refresh: bool) -> LinearStatus {
        let mut st = LinearStatus { connected: false, source: None, workspace: None, user: None, teams: vec![], settings: self.settings(), error: None };
        let (key, source) = match self.key().await {
            Ok(Some(k)) => k,
            Ok(None) => return st,
            Err(e) => {
                st.error = Some(format!("{e:#}"));
                return st;
            }
        };
        st.source = Some(source);
        if refresh {
            *self.me.lock() = None;
        }
        apply_me(&mut st, self.me(&key).await);
        st
    }

    async fn me(&self, key: &str) -> anyhow::Result<Me> {
        if let Some((at, me)) = self.me.lock().clone()
            && at.elapsed() < ME_TTL
        {
            return Ok(me);
        }
        let me = fetch_me(key).await?;
        *self.me.lock() = Some((Instant::now(), me.clone()));
        Ok(me)
    }

    /// Checks `key` with Linear, then stores it in the Keychain. A rejected key is not stored.
    pub async fn set_key(&self, key: &str) -> anyhow::Result<()> {
        let key = key.trim().to_owned();
        if key.is_empty() {
            return Err(crate::error::invalid("Linear: the API key is empty"));
        }
        let me = fetch_me(&key).await?;
        let secrets = self.secrets.clone();
        let stored = key.clone();
        tokio::task::spawn_blocking(move || secrets.set(ACCOUNT, &stored)).await.map_err(|e| anyhow::anyhow!("keychain task: {e}"))??;
        *self.stored.lock() = Some(Some(key));
        self.issues.clear();
        // With `LINEAR_API_KEY` set, that key stays in use: its `me` is asked again.
        *self.me.lock() = if self.env_key.is_none() { Some((Instant::now(), me)) } else { None };
        Ok(())
    }

    /// Removes the key from the Keychain. `LINEAR_API_KEY` stays.
    pub async fn clear_key(&self) -> anyhow::Result<()> {
        let secrets = self.secrets.clone();
        tokio::task::spawn_blocking(move || secrets.delete(ACCOUNT)).await.map_err(|e| anyhow::anyhow!("keychain task: {e}"))??;
        *self.stored.lock() = Some(None);
        self.issues.clear();
        *self.me.lock() = None;
        Ok(())
    }

    /// Issues by key, in order. Cached.
    pub async fn lookup(&self, keys: &[String]) -> anyhow::Result<Vec<LinearIssueEntry>> {
        let key = self.require_key().await?;
        self.issues.lookup(&key, keys).await
    }

    /// Up to 25 issues (see `Issues::search`).
    pub async fn search(&self, query: Option<&str>) -> anyhow::Result<Vec<LinearIssue>> {
        let key = self.require_key().await?;
        self.issues.search(&key, query).await
    }
}

/// The status with a key, from Linear's answer about the key. Connected: Linear has not rejected
/// the key. Unreachable (no network, a timeout): still connected, with `error` set and no
/// workspace; the frontend checks again later.
fn apply_me(st: &mut LinearStatus, me: anyhow::Result<Me>) {
    match me {
        Ok(me) => {
            st.connected = true;
            st.user = Some(me.user);
            st.workspace = Some(me.workspace);
            st.teams = me.teams;
        }
        Err(e) => {
            st.connected = crate::error::code_of(&e) != Some(crate::api::ErrorCode::AuthRequired);
            st.error = Some(format!("{e:#}"));
        }
    }
}

async fn fetch_me(key: &str) -> anyhow::Result<Me> {
    let q = "query { viewer { name } organization { name urlKey } teams(first: 100) { nodes { key name } } }";
    let data = client::graphql(key, q, json!({})).await?;
    let s = |v: &serde_json::Value| v.as_str().unwrap_or_default().to_owned();
    Ok(Me {
        user: s(&data["viewer"]["name"]),
        workspace: LinearWorkspace { name: s(&data["organization"]["name"]), url_key: s(&data["organization"]["urlKey"]) },
        teams: data["teams"]["nodes"]
            .as_array()
            .map_or(&[][..], Vec::as_slice)
            .iter()
            .map(|t| LinearTeam { key: s(&t["key"]), name: s(&t["name"]) })
            .filter(|t| !t.key.is_empty())
            .collect(),
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::library::MemorySecrets;
    use futures_util::FutureExt;
    use std::sync::atomic::{AtomicUsize, Ordering};

    pub(crate) fn issue(key: &str) -> LinearIssue {
        issues::tests::issue(key, crate::api::LinearStateType::Started)
    }

    /// A Linear with `secrets` and `env`; its lookups count in the returned counter and see the key.
    pub(crate) fn linear(dir: &std::path::Path, stored: Option<&str>, env: Option<&str>) -> (Linear, Arc<Mutex<Vec<String>>>) {
        let secrets = MemorySecrets::default();
        if let Some(k) = stored {
            secrets.set(ACCOUNT, k).unwrap();
        }
        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let log = seen.clone();
        let issues = issues::Issues::with_fetch(Arc::new(move |api_key: String, keys: Vec<String>| {
            log.lock().push(api_key);
            async move {
                Ok(keys.iter().map(|k| LinearIssueEntry::Found { issue: Box::new(issues::tests::issue(k, crate::api::LinearStateType::Started)) }).collect())
            }
            .boxed()
        }));
        (Linear::with_parts(dir.to_owned(), Arc::new(secrets), env.map(str::to_owned), issues), seen)
    }

    #[tokio::test]
    async fn no_key_fails_without_a_fetch() {
        let dir = tempfile::tempdir().unwrap();
        let (l, seen) = linear(dir.path(), None, None);
        let e = l.lookup(&["HAR-1".into()]).await.unwrap_err();
        assert_eq!(crate::error::code_of(&e), Some(crate::api::ErrorCode::AuthRequired));
        assert!(l.search(None).await.is_err());
        assert!(seen.lock().is_empty());
        let st = l.status(false).await;
        assert_eq!((st.connected, st.source, st.error), (false, None, None));
    }

    #[tokio::test]
    async fn env_wins_over_the_keychain() {
        let dir = tempfile::tempdir().unwrap();
        let (l, seen) = linear(dir.path(), Some("lin_api_keychain"), Some("lin_api_env"));
        assert_eq!(l.key().await.unwrap(), Some(("lin_api_env".into(), LinearKeySource::Env)));
        l.lookup(&["HAR-1".into()]).await.unwrap();
        assert_eq!(*seen.lock(), ["lin_api_env"]);

        let (l, seen) = linear(dir.path(), Some("lin_api_keychain"), None);
        assert_eq!(l.key().await.unwrap(), Some(("lin_api_keychain".into(), LinearKeySource::Keychain)));
        l.lookup(&["OPS-2".into()]).await.unwrap();
        assert_eq!(*seen.lock(), ["lin_api_keychain"]);
        l.clear_key().await.unwrap();
        assert_eq!(l.key().await.unwrap(), None);
    }

    #[test]
    fn settings_default_when_missing_or_partial() {
        let dir = tempfile::tempdir().unwrap();
        let (l, _) = linear(dir.path(), None, None);
        assert_eq!(l.settings(), LinearSettings::default());
        std::fs::write(dir.path().join("linear.json"), r#"{"agent_tools": false}"#).unwrap();
        assert_eq!(l.settings(), LinearSettings { agent_tools: false, ..Default::default() });
        std::fs::write(dir.path().join("linear.json"), r#"{"prefixes": "HAR"}"#).unwrap();
        assert_eq!(l.settings(), LinearSettings::default());
    }

    #[test]
    fn unreachable_stays_connected_a_rejected_key_does_not() {
        let base = || LinearStatus {
            connected: false,
            source: Some(LinearKeySource::Keychain),
            workspace: None,
            user: None,
            teams: vec![],
            settings: LinearSettings::default(),
            error: None,
        };
        let mut st = base();
        apply_me(&mut st, Err(crate::error::unavailable("Linear: error sending request")));
        assert!(st.connected);
        assert_eq!(st.error.as_deref(), Some("Linear: error sending request"));
        assert_eq!(st.workspace, None);
        let mut st = base();
        apply_me(&mut st, Err(crate::error::timeout("Linear: timed out")));
        assert!(st.connected);
        let mut st = base();
        apply_me(&mut st, Err(crate::error::auth_required("Linear: the API key was rejected")));
        assert!(!st.connected);
        assert!(st.error.as_deref().is_some_and(|e| e.contains("rejected")));
        let mut st = base();
        let me = Me { user: "Ada".into(), workspace: LinearWorkspace { name: "Acme".into(), url_key: "acme".into() }, teams: vec![] };
        apply_me(&mut st, Ok(me));
        assert!(st.connected && st.error.is_none() && st.workspace.is_some());
    }

    #[tokio::test]
    async fn the_keychain_is_read_once() {
        struct Counting(AtomicUsize);
        impl Secrets for Counting {
            fn get(&self, _: &str) -> anyhow::Result<Option<String>> {
                self.0.fetch_add(1, Ordering::SeqCst);
                Ok(Some("lin_api_x".into()))
            }
            fn set(&self, _: &str, _: &str) -> anyhow::Result<()> {
                Ok(())
            }
            fn delete(&self, _: &str) -> anyhow::Result<()> {
                Ok(())
            }
        }
        let secrets = Arc::new(Counting(AtomicUsize::new(0)));
        let dir = tempfile::tempdir().unwrap();
        let l = Linear::with_parts(dir.path().to_owned(), secrets.clone(), None, issues::Issues::default());
        assert!(l.has_key().await);
        assert!(l.has_key().await);
        assert_eq!(secrets.0.load(Ordering::SeqCst), 1);
    }
}
