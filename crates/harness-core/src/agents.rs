//! Agents: installed from the ACP Registry onto the managed toolchain (ADR 0007), or added by
//! hand as Custom Agents. Installed Agents are recorded in `agents.json`; files live in
//! `agents/<id>/<version>/`. The config option values last picked per Agent are in
//! `agent-config.json` and given to each new Session's Agent.

use parking_lot::{Mutex, RwLock};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Deserialize;
use serde_json::Value;

use crate::api::{AgentInfo, AgentSource, InstallInfo, PreviousInstall, RegistryAgent};
use crate::toolchain::Toolchain;

pub const REGISTRY_URL: &str = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";

/// One registry entry as published (see the registry's FORMAT.md).
#[derive(Debug, Clone, Deserialize)]
pub struct Entry {
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub description: String,
    pub icon: Option<String>,
    pub website: Option<String>,
    pub repository: Option<String>,
    pub distribution: Distribution,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Distribution {
    pub npx: Option<Package>,
    pub uvx: Option<Package>,
    #[serde(default)]
    pub binary: BTreeMap<String, Binary>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Package {
    pub package: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Binary {
    pub archive: String,
    pub sha256: Option<String>,
    pub cmd: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
}

#[derive(Deserialize)]
struct Index {
    agents: Vec<Value>,
}

impl Entry {
    /// How this machine would install it: a binary for this platform first, then npx, then uvx.
    fn method(&self) -> Option<&'static str> {
        if self.distribution.binary.contains_key(crate::toolchain::platform()) {
            Some("binary")
        } else if self.distribution.npx.is_some() {
            Some("npx")
        } else if self.distribution.uvx.is_some() {
            Some("uvx")
        } else {
            None
        }
    }
}

pub struct Agents {
    data_dir: PathBuf,
    registry_url: String,
    /// Agents given by the embedder (tests, dev); not persisted.
    fixed: Vec<AgentInfo>,
    installed: RwLock<Vec<AgentInfo>>,
    /// Agent id -> config option id -> value last picked.
    config: RwLock<BTreeMap<String, BTreeMap<String, String>>>,
    pub toolchain: Toolchain,
    install_lock: tokio::sync::Mutex<()>,
    /// One registry download at a time: two would write the same `.tmp` file.
    refresh_lock: tokio::sync::Mutex<()>,
    /// Versions running Agent processes use: not removed until the last one exits.
    in_use: Arc<InUse>,
    /// Set by `stop_installs` (quit): an install in flight stops and no new one starts.
    stop: tokio::sync::watch::Sender<bool>,
}

/// A step of `Agents::install_with`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallStep {
    /// `percent` is `None` when the size is unknown (npx, uvx).
    Download { percent: Option<u8> },
    /// The conformance check of the new version runs.
    Check,
}

pub type OnStep = Arc<dyn Fn(InstallStep) + Send + Sync>;

/// Use counts of Agent versions, and the versions pruned while in use.
#[derive(Default)]
struct InUse {
    counts: Mutex<HashMap<(String, String), usize>>,
    /// Version dirs to remove when their last process exits.
    orphans: Mutex<HashMap<(String, String), PathBuf>>,
}

/// Keeps an Agent version's files while it lives (see `Agents::use_version`).
pub struct VersionGuard {
    in_use: Arc<InUse>,
    key: (String, String),
}

impl Drop for VersionGuard {
    fn drop(&mut self) {
        let mut counts = self.in_use.counts.lock();
        let last = counts.get_mut(&self.key).is_some_and(|n| {
            *n -= 1;
            *n == 0
        });
        if last {
            counts.remove(&self.key);
            if let Some(dir) = self.in_use.orphans.lock().remove(&self.key) {
                let _ = std::fs::remove_dir_all(dir);
            }
        }
    }
}

impl Agents {
    pub fn open(data_dir: &Path, registry_url: String, fixed: Vec<AgentInfo>) -> anyhow::Result<Self> {
        let installed = Self::installed_file(data_dir).load_or_default()?;
        let config = Self::config_file(data_dir).load_or_default()?;
        Ok(Self {
            data_dir: data_dir.to_owned(),
            registry_url,
            fixed,
            installed: RwLock::new(installed),
            config: RwLock::new(config),
            toolchain: Toolchain::new(data_dir),
            install_lock: Default::default(),
            refresh_lock: Default::default(),
            in_use: Default::default(),
            stop: tokio::sync::watch::Sender::new(false),
        })
    }

    fn installed_file(data_dir: &Path) -> crate::persist::JsonFile<Vec<AgentInfo>> {
        crate::persist::JsonFile::in_dir(data_dir, "agents.json")
    }

    fn config_file(data_dir: &Path) -> crate::persist::JsonFile<BTreeMap<String, BTreeMap<String, String>>> {
        crate::persist::JsonFile::in_dir(data_dir, "agent-config.json")
    }

    pub fn list(&self) -> Vec<AgentInfo> {
        let mut all = self.fixed.clone();
        all.extend(self.installed.read().iter().cloned());
        all
    }

    pub fn get(&self, id: &str) -> Option<AgentInfo> {
        self.list().into_iter().find(|a| a.id == id)
    }

    fn save(&self, agents: &[AgentInfo]) -> anyhow::Result<()> {
        crate::persist::JsonFile::<Vec<AgentInfo>>::in_dir(&self.data_dir, "agents.json").save(&agents.to_vec())
    }

    /// Config option values last picked for the Agent (id -> value).
    pub fn remembered_config(&self, agent_id: &str) -> BTreeMap<String, String> {
        self.config.read().get(agent_id).cloned().unwrap_or_default()
    }

    /// Records a picked config option value, so new Sessions with this Agent start with it.
    pub fn remember_config(&self, agent_id: &str, config_id: &str, value: &str) -> anyhow::Result<()> {
        let mut all = self.config.write();
        // In memory only once saved.
        let mut next = all.clone();
        next.entry(agent_id.to_owned()).or_default().insert(config_id.to_owned(), value.to_owned());
        Self::config_file(&self.data_dir).save(&next)?;
        *all = next;
        Ok(())
    }

    fn upsert(&self, agent: AgentInfo) -> anyhow::Result<()> {
        let mut all = self.installed.write();
        let mut next = all.clone();
        next.retain(|a| a.id != agent.id);
        next.push(agent);
        self.save(&next)?;
        *all = next;
        Ok(())
    }

    /// Registry entries, from the cache unless `refresh` (or no cache yet).
    pub async fn registry(&self, refresh: bool) -> anyhow::Result<Vec<RegistryAgent>> {
        let installed = self.list();
        Ok(self
            .entries(refresh)
            .await?
            .into_iter()
            .map(|e| RegistryAgent {
                installed_version: installed
                    .iter()
                    .find(|a| matches!(&a.source, AgentSource::Registry { registry_id } if *registry_id == e.id))
                    .and_then(|a| a.version.clone()),
                install_method: e.method().map(str::to_owned),
                id: e.id,
                name: e.name,
                version: e.version,
                description: e.description,
                icon: e.icon,
                website: e.website.or(e.repository),
            })
            .collect())
    }

    /// Marks `version` of Agent `id` as used until the guard drops: an update does not remove its files.
    pub fn use_version(&self, id: &str, version: &str) -> VersionGuard {
        let key = (id.to_owned(), version.to_owned());
        *self.in_use.counts.lock().entry(key.clone()).or_default() += 1;
        VersionGuard { in_use: self.in_use.clone(), key }
    }

    /// Registry entries from the cache only; `None` before the first download.
    pub fn cached_entries(&self) -> Option<Vec<Entry>> {
        let bytes = std::fs::read(self.data_dir.join("registry-cache.json")).ok()?;
        let index: Index = serde_json::from_slice(&bytes).ok()?;
        Some(index.agents.into_iter().filter_map(|a| serde_json::from_value(a).ok()).collect())
    }

    async fn entries(&self, refresh: bool) -> anyhow::Result<Vec<Entry>> {
        let cache = self.data_dir.join("registry-cache.json");
        let _refreshing = self.refresh_lock.lock().await;
        if refresh || !cache.exists() {
            let tmp = cache.with_extension("json.tmp");
            let url = &self.registry_url;
            crate::http::download(url, &tmp, &crate::http::Opts::index().insecure(!url.starts_with("https://")))
                .await
                .map_err(|e| crate::error::from_http(&e, format!("download {url}: {e}")))?;
            std::fs::rename(&tmp, &cache)?;
        }
        let index: Index = serde_json::from_slice(&std::fs::read(&cache)?)?;
        // Skip entries this version of the Harness cannot parse rather than failing the list.
        Ok(index.agents.into_iter().filter_map(|a| serde_json::from_value(a).ok()).collect())
    }

    /// A registry that is not https (a file or local test registry) may list such URLs too.
    fn http_opts(&self) -> crate::http::Opts {
        crate::http::Opts::download().insecure(!self.registry_url.starts_with("https://"))
    }

    async fn fetch(&self, url: &str, dest: &Path, sha256: Option<&str>, on_step: &OnStep) -> anyhow::Result<String> {
        let step = on_step.clone();
        let last = Arc::new(Mutex::new(None::<u8>));
        let progress = crate::http::Progress::new(move |got, total| {
            let percent = total.filter(|t| *t > 0).map(|t| (got.min(t) * 100 / t) as u8);
            // Once per percent, not per chunk.
            let mut l = last.lock();
            if percent.is_some() && *l != percent {
                *l = percent;
                step(InstallStep::Download { percent });
            }
        });
        crate::http::download(url, dest, &self.http_opts().sha256(sha256).on_progress(progress))
            .await
            .map_err(|e| crate::error::from_http(&e, format!("download {url}: {e}")))
    }

    /// The installed (not fixed) record of `id`.
    fn installed_agent(&self, id: &str) -> Option<AgentInfo> {
        self.installed.read().iter().find(|a| a.id == id).cloned()
    }

    /// Installs (or updates to) the registry's current version of `registry_id`, side by side
    /// with the current one. The Agent switches to it only if the conformance check passes; the
    /// current version stays as the rollback target. A binary without a sha256 in the registry
    /// is refused unless `allow_unverified`.
    pub async fn install(&self, registry_id: &str, allow_unverified: bool) -> anyhow::Result<AgentInfo> {
        self.install_with(registry_id, allow_unverified, Arc::new(|_| {})).await
    }

    /// `install`, reporting its steps to `on_step`.
    pub async fn install_with(&self, registry_id: &str, allow_unverified: bool, on_step: OnStep) -> anyhow::Result<AgentInfo> {
        let entry = self
            .entries(false)
            .await?
            .into_iter()
            .find(|e| e.id == registry_id)
            .ok_or_else(|| crate::error::not_found(format!("{registry_id} is not in the ACP Registry")))?;
        let _guard = self.install_lock.lock().await;
        if *self.stop.borrow() {
            return Err(stopping());
        }
        let existing = self.installed_agent(&entry.id);
        if let Some(cur) = &existing {
            if cur.version.as_deref() == Some(entry.version.as_str()) {
                return Ok(cur.clone());
            }
            if cur.install.held {
                return Err(crate::error::conflict(format!(
                    "{} is held at v{}; release the hold to update",
                    entry.name,
                    cur.version.as_deref().unwrap_or("?")
                )));
            }
        }
        let dir = self.data_dir.join("agents").join(&entry.id).join(&entry.version);
        let key = (entry.id.clone(), entry.version.clone());
        let previous = existing.as_ref().and_then(|c| c.install.previous.clone()).filter(|p| p.version == entry.version);
        // The directory held the rollback target (after a rollback): that target is gone now.
        let dir_was_previous = previous.is_some();
        // Running Agent processes use this version's files: never delete them under those. The
        // rollback target's files are reused as they are; any other such directory waits.
        let reuse = if dir.exists() && self.in_use.counts.lock().contains_key(&key) {
            match previous.filter(|p| Path::new(&p.command).exists()) {
                Some(p) => Some(Installed { command: p.command.into(), args: p.args, env: p.env, sha256: p.sha256, unverified: p.unverified }),
                None => {
                    return Err(crate::error::conflict(format!(
                        "{} v{} is still used by running Sessions; update again once they end",
                        entry.name, entry.version
                    )));
                }
            }
        } else {
            None
        };
        self.in_use.orphans.lock().remove(&key);
        let reused = reuse.is_some();
        let installed = match reuse {
            Some(r) => r,
            None => {
                if dir.exists() {
                    std::fs::remove_dir_all(&dir)?;
                }
                std::fs::create_dir_all(&dir)?;
                on_step(InstallStep::Download { percent: None });
                match self.unless_stopped(self.install_into(&entry, &dir, allow_unverified, &on_step)).await {
                    Ok(r) => r,
                    Err(e) => {
                        self.discard(&key, &dir);
                        if dir_was_previous {
                            self.drop_previous(&entry.id);
                        }
                        return Err(e.context(format!("installing {}", entry.name)));
                    }
                }
            }
        };
        let mut agent = AgentInfo {
            id: entry.id.clone(),
            name: entry.name.clone(),
            command: installed.command.display().to_string(),
            args: installed.args,
            env: installed.env,
            source: AgentSource::Registry { registry_id: entry.id.clone() },
            version: Some(entry.version.clone()),
            icon: entry.icon.clone(),
            install: InstallInfo { sha256: installed.sha256, unverified: installed.unverified, ..Default::default() },
        };
        on_step(InstallStep::Check);
        let path = self.toolchain.path();
        let check = async { Ok(crate::conformance::check(&agent, &path, crate::conformance::CHECK_TIMEOUT).await) };
        let Ok(check) = self.unless_stopped(check).await else {
            // Reused files were whole before and still are: only a fresh install is half done.
            if !reused {
                self.discard(&key, &dir);
                if dir_was_previous {
                    self.drop_previous(&entry.id);
                }
            }
            return Err(stopping());
        };
        if !check.passed {
            self.discard(&key, &dir);
            let why = check.error.clone().unwrap_or_default();
            if let Some(mut cur) = existing {
                // Keep the current version, and show why the update was refused.
                if dir_was_previous {
                    cur.install.previous = None;
                }
                cur.install.check = Some(check);
                self.upsert(cur)?;
            }
            return Err(crate::error::agent_unavailable(format!(
                "{} v{} failed the conformance check and was not installed: {why}",
                entry.name, entry.version
            )));
        }
        agent.install.check = Some(check);
        agent.install.previous = existing.and_then(|c| previous_of(&c));
        let keep: Vec<String> = [Some(entry.version.clone()), agent.install.previous.as_ref().map(|p| p.version.clone())].into_iter().flatten().collect();
        self.upsert(agent.clone())?;
        // Versions older than the previous one go; versions running Agents use go when they exit.
        self.prune(&entry.id, &keep);
        Ok(agent)
    }

    /// Runs `work` until it ends or `stop_installs` is called; then drops it, which ends the
    /// processes it runs (`proc::run`, the conformance check's Agent) and removes its staging dirs.
    async fn unless_stopped<T>(&self, work: impl std::future::Future<Output = anyhow::Result<T>>) -> anyhow::Result<T> {
        let mut stop = self.stop.subscribe();
        tokio::select! {
            r = work => r,
            _ = stop.wait_for(|s| *s) => Err(stopping()),
        }
    }

    /// Stops an install or update in flight and refuses new ones (quit); returns once none runs.
    pub async fn stop_installs(&self) {
        self.stop.send_replace(true);
        drop(self.install_lock.lock().await);
    }

    fn drop_previous(&self, id: &str) {
        let mut all = self.installed.write();
        let mut next = all.clone();
        if let Some(a) = next.iter_mut().find(|a| a.id == id) {
            a.install.previous = None;
            if self.save(&next).is_ok() {
                *all = next;
            }
        }
    }

    /// Removes the version directories of `id` that are not in `keep`; one a running Agent uses
    /// goes when its last process exits.
    fn prune(&self, id: &str, keep: &[String]) {
        let Ok(entries) = std::fs::read_dir(self.data_dir.join("agents").join(id)) else { return };
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if !keep.contains(&name) {
                self.discard(&(id.to_owned(), name), &e.path());
            }
        }
    }

    /// Removes the directory of version `key` now, or when its last process exits.
    fn discard(&self, key: &(String, String), dir: &Path) {
        let counts = self.in_use.counts.lock();
        if counts.contains_key(key) {
            self.in_use.orphans.lock().insert(key.clone(), dir.to_owned());
        } else {
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    /// Switches back to the previous version and holds the Agent there; the version rolled back
    /// from becomes the new previous.
    pub async fn rollback(&self, id: &str) -> anyhow::Result<AgentInfo> {
        let _guard = self.install_lock.lock().await;
        let cur = self.installed_agent(id).ok_or_else(|| crate::error::not_found(format!("unknown Agent {id}")))?;
        let prev = cur.install.previous.clone().ok_or_else(|| crate::error::conflict(format!("{} has no previous version", cur.name)))?;
        if !Path::new(&prev.command).exists() {
            return Err(crate::error::agent_unavailable(format!("the files of {} v{} are gone", cur.name, prev.version)));
        }
        let agent = AgentInfo {
            command: prev.command,
            args: prev.args,
            env: prev.env,
            version: Some(prev.version),
            install: InstallInfo { sha256: prev.sha256, unverified: prev.unverified, previous: previous_of(&cur), held: true, check: None },
            ..cur
        };
        self.upsert(agent.clone())?;
        Ok(agent)
    }

    /// Holds an installed Agent at its current version, or releases it.
    pub fn hold(&self, id: &str, hold: bool) -> anyhow::Result<AgentInfo> {
        let mut all = self.installed.write();
        let mut next = all.clone();
        let a = next.iter_mut().find(|a| a.id == id).ok_or_else(|| crate::error::not_found(format!("unknown Agent {id}")))?;
        a.install.held = hold;
        let agent = a.clone();
        self.save(&next)?;
        *all = next;
        Ok(agent)
    }

    async fn install_into(&self, entry: &Entry, dir: &Path, allow_unverified: bool, on_step: &OnStep) -> anyhow::Result<Installed> {
        let d = &entry.distribution;
        match entry.method() {
            Some("binary") => {
                let b = &d.binary[crate::toolchain::platform()];
                if b.sha256.is_none() && !allow_unverified {
                    return Err(crate::error::policy_denied(format!("{} lists no sha256 in the ACP Registry, so the download cannot be verified", entry.name)));
                }
                let sha256;
                if crate::toolchain::is_archive(&b.archive) {
                    let name = b.archive.rsplit('/').next().unwrap_or("archive").split('?').next().unwrap_or("archive");
                    let archive = dir.join(format!(".download-{name}"));
                    sha256 = self.fetch(&b.archive, &archive, b.sha256.as_deref(), on_step).await?;
                    crate::toolchain::unpack(&archive, dir).await?;
                    std::fs::remove_file(&archive)?;
                } else {
                    let target = dir.join(b.cmd.trim_start_matches("./"));
                    sha256 = self.fetch(&b.archive, &target, b.sha256.as_deref(), on_step).await?;
                }
                let cmd = dir.join(b.cmd.trim_start_matches("./"));
                if !cmd.exists() {
                    return Err(crate::error::agent_unavailable(format!("{} not found in the downloaded archive", b.cmd)));
                }
                make_executable(&cmd)?;
                Ok(Installed { command: cmd, args: b.args.clone(), env: b.env.clone(), sha256: Some(sha256), unverified: b.sha256.is_none() })
            }
            Some("npx") => {
                let p = d.npx.as_ref().ok_or_else(|| crate::error::agent_unavailable("registry entry has no npx distribution"))?;
                let node_bin = self.toolchain.node().await?;
                run(
                    node_bin.join("npm"),
                    crate::proc::Opts::new(crate::proc::INSTALL)
                        .args(["install", "--no-audit", "--no-fund", "--loglevel=error", "--prefix"])
                        .arg(dir)
                        .arg(&p.package)
                        .env("PATH", self.toolchain.path()),
                )
                .await?;
                let bin = npm_bin(dir, &package_name(&p.package))?;
                Ok(Installed { command: bin, args: p.args.clone(), env: p.env.clone(), sha256: None, unverified: false })
            }
            Some("uvx") => {
                let p = d.uvx.as_ref().ok_or_else(|| crate::error::agent_unavailable("registry entry has no uvx distribution"))?;
                let uv_bin = self.toolchain.uv().await?;
                let tc = self.toolchain.root();
                run(
                    uv_bin.join("uv"),
                    crate::proc::Opts::new(crate::proc::INSTALL)
                        .args(["tool", "install", &p.package])
                        .env("UV_TOOL_DIR", dir.join("tools"))
                        .env("UV_TOOL_BIN_DIR", dir.join("bin"))
                        .env("UV_PYTHON_INSTALL_DIR", tc.join("python"))
                        .env("UV_CACHE_DIR", tc.join("uv-cache"))
                        .env("PATH", self.toolchain.path()),
                )
                .await?;
                let bin_dir = dir.join("bin");
                let wanted = bin_dir.join(python_name(&p.package));
                let bin = if wanted.exists() {
                    wanted
                } else {
                    let mut entries: Vec<PathBuf> = std::fs::read_dir(&bin_dir)?.filter_map(|e| e.ok().map(|e| e.path())).collect();
                    anyhow::ensure!(entries.len() == 1, "cannot tell which executable {} provides", p.package);
                    entries.remove(0)
                };
                Ok(Installed { command: bin, args: p.args.clone(), env: p.env.clone(), sha256: None, unverified: false })
            }
            _ => Err(crate::error::agent_unavailable(format!("{} has no distribution for {}", entry.name, crate::toolchain::platform()))),
        }
    }

    pub fn add_custom(&self, name: String, command: String, args: Vec<String>, env: BTreeMap<String, String>) -> anyhow::Result<AgentInfo> {
        let agent = AgentInfo {
            id: format!("custom-{}", crate::git::slug(&name)),
            name,
            command,
            args,
            env,
            source: AgentSource::Custom,
            version: None,
            icon: None,
            install: Default::default(),
        };
        if self.get(&agent.id).is_some() {
            return Err(crate::error::conflict(format!("an Agent with id {} already exists", agent.id)));
        }
        self.upsert(agent.clone())?;
        Ok(agent)
    }

    pub fn remove(&self, id: &str) -> anyhow::Result<()> {
        let mut all = self.installed.write();
        let mut next = all.clone();
        next.retain(|a| a.id != id);
        if next.len() == all.len() {
            return Err(crate::error::not_found(format!("unknown Agent {id}")));
        }
        self.save(&next)?;
        *all = next;
        let _ = std::fs::remove_dir_all(self.data_dir.join("agents").join(id));
        Ok(())
    }
}

/// Marks the error of an install that `Agents::stop_installs` ended.
#[derive(Debug)]
struct Stopped;

impl std::fmt::Display for Stopped {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("the Harness is shutting down")
    }
}

fn stopping() -> anyhow::Error {
    crate::error::unavailable("the Harness is shutting down").context(Stopped)
}

/// Whether `e` ends an install that `Agents::stop_installs` stopped (not one that failed).
pub(crate) fn is_stopped(e: &anyhow::Error) -> bool {
    e.downcast_ref::<Stopped>().is_some()
}

/// Whether version `a` is newer than `b`: dotted numbers compared in order (`1.10.0` > `1.9.2`); a
/// pre-release suffix (`-beta.1`) is older than the plain version, and two suffixes compare by
/// their dot-separated parts as semver does (`beta.2` > `beta.1`, `rc.10` > `rc.9`, `beta` > `alpha`).
/// Build metadata (`+abc`) is ignored. Versions that do not parse count as newer when they differ.
pub fn newer(a: &str, b: &str) -> bool {
    match (parse_version(a), parse_version(b)) {
        (Some(x), Some(y)) => x.cmp_to(&y) == std::cmp::Ordering::Greater,
        _ => a != b,
    }
}

/// `true` when `a` and `b` have the same major.minor (`1.2.3` and `1.2.9`).
pub fn same_minor(a: &str, b: &str) -> bool {
    match (parse_version(a), parse_version(b)) {
        (Some(x), Some(y)) => x.padded(2)[..2] == y.padded(2)[..2],
        _ => false,
    }
}

/// `1.2.3` (a leading `v` allowed) and its pre-release parts (`None`: a release).
struct Version {
    nums: Vec<u64>,
    pre: Option<Vec<String>>,
}

impl Version {
    /// The numbers padded with zeros to at least `len`.
    fn padded(&self, len: usize) -> Vec<u64> {
        let mut n = self.nums.clone();
        n.resize(n.len().max(len), 0);
        n
    }

    fn cmp_to(&self, other: &Self) -> std::cmp::Ordering {
        use std::cmp::Ordering;
        let len = self.nums.len().max(other.nums.len());
        self.padded(len).cmp(&other.padded(len)).then_with(|| match (&self.pre, &other.pre) {
            (None, None) => Ordering::Equal,
            (None, Some(_)) => Ordering::Greater,
            (Some(_), None) => Ordering::Less,
            (Some(x), Some(y)) => {
                for (p, q) in x.iter().zip(y) {
                    let o = match (p.parse::<u64>(), q.parse::<u64>()) {
                        (Ok(p), Ok(q)) => p.cmp(&q),
                        // A numeric part is lower than a word.
                        (Ok(_), Err(_)) => Ordering::Less,
                        (Err(_), Ok(_)) => Ordering::Greater,
                        (Err(_), Err(_)) => p.cmp(q),
                    };
                    if o != Ordering::Equal {
                        return o;
                    }
                }
                x.len().cmp(&y.len())
            }
        })
    }
}

fn parse_version(v: &str) -> Option<Version> {
    let v = v.trim().trim_start_matches('v');
    let v = v.split('+').next().unwrap_or(v);
    let (core, pre) = match v.split_once('-') {
        Some((core, pre)) => (core, Some(pre.split('.').map(str::to_owned).collect())),
        None => (v, None),
    };
    let nums = core.split('.').map(|p| p.parse::<u64>().ok()).collect::<Option<Vec<_>>>()?;
    Some(Version { nums, pre })
}

/// What an install produced.
struct Installed {
    command: PathBuf,
    args: Vec<String>,
    env: BTreeMap<String, String>,
    /// Hash of the downloaded artifact (binary installs).
    sha256: Option<String>,
    unverified: bool,
}

/// The launch spec of `a` as a rollback target (registry installs with a version only).
fn previous_of(a: &AgentInfo) -> Option<PreviousInstall> {
    Some(PreviousInstall {
        version: a.version.clone()?,
        command: a.command.clone(),
        args: a.args.clone(),
        env: a.env.clone(),
        sha256: a.install.sha256.clone(),
        unverified: a.install.unverified,
    })
}

async fn run(program: PathBuf, opts: crate::proc::Opts) -> anyhow::Result<()> {
    let out = crate::proc::run(program, opts).await?;
    anyhow::ensure!(out.success(), "{}", String::from_utf8_lossy(if out.stderr.is_empty() { &out.stdout } else { &out.stderr }).trim());
    Ok(())
}

/// `@scope/name@1.2.3` -> `@scope/name`.
fn package_name(spec: &str) -> String {
    match spec[1..].find('@') {
        Some(i) => spec[..i + 1].to_owned(),
        None => spec.to_owned(),
    }
}

/// `name[extra]==1.2` -> `name`.
fn python_name(spec: &str) -> String {
    spec.split(|c: char| "[=<>~!@ ".contains(c)).next().unwrap_or(spec).to_owned()
}

/// The executable an npm package installs: its only `bin`, or the one named after the package.
fn npm_bin(prefix: &Path, package: &str) -> anyhow::Result<PathBuf> {
    let manifest: Value = serde_json::from_slice(&std::fs::read(prefix.join("node_modules").join(package).join("package.json"))?)?;
    let short = package.rsplit('/').next().unwrap_or(package);
    let name = match manifest.get("bin") {
        Some(Value::String(_)) => short.to_owned(),
        Some(Value::Object(m)) if let (1, Some(k)) = (m.len(), m.keys().next()) => k.clone(),
        Some(Value::Object(m)) => {
            m.keys().find(|k| k.as_str() == short).or_else(|| m.keys().next()).cloned().ok_or_else(|| anyhow::anyhow!("{package} declares no executable"))?
        }
        _ => anyhow::bail!("{package} declares no executable"),
    };
    let bin = prefix.join("node_modules").join(".bin").join(name);
    anyhow::ensure!(bin.exists(), "{} missing after install", bin.display());
    Ok(bin)
}

fn make_executable(p: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let mut perm = std::fs::metadata(p)?.permissions();
    perm.set_mode(perm.mode() | 0o755);
    std::fs::set_permissions(p, perm)
}

#[cfg(test)]
mod tests {

    fn open(dir: &Path) -> Agents {
        Agents::open(dir, REGISTRY_URL.to_owned(), vec![]).unwrap()
    }

    #[test]
    fn only_the_stop_signal_counts_as_stopped() {
        let stopped = stopping().context("installing Made-up Agent");
        assert!(is_stopped(&stopped));
        assert_eq!(crate::error::code_of(&stopped), Some(crate::api::ErrorCode::Unavailable), "the code stays");
        let failed = crate::error::unavailable("the Harness is shutting down").context("installing Made-up Agent");
        assert!(!is_stopped(&failed), "an error with the same code and text is a failure");
        assert!(!is_stopped(&crate::error::agent_unavailable("failed the conformance check")));
    }

    #[test]
    fn reads_the_file_formats_of_today() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(
            d.path().join("agents.json"),
            r#"[{"id":"mine","name":"Mine","command":"/bin/mine","args":["--acp"],"env":{"A":"b"},"source":{"type":"custom"},"version":null,"icon":null}]"#,
        )
        .unwrap();
        std::fs::write(d.path().join("agent-config.json"), r#"{"mine":{"model":"fast"}}"#).unwrap();
        let a = open(d.path());
        assert_eq!(a.get("mine").unwrap().args, vec!["--acp"]);
        assert_eq!(a.remembered_config("mine")["model"], "fast");
        a.remember_config("mine", "effort", "high").unwrap();
        let written: serde_json::Value = serde_json::from_slice(&std::fs::read(d.path().join("agent-config.json")).unwrap()).unwrap();
        assert_eq!(written, serde_json::json!({"mine": {"effort": "high", "model": "fast"}}));
    }

    #[cfg(unix)]
    #[test]
    fn a_refused_save_leaves_the_agents_and_remembered_config_unchanged() {
        use std::os::unix::fs::PermissionsExt;
        let d = tempfile::tempdir().unwrap();
        let a = open(d.path());
        let mine = a.add_custom("Mine".into(), "/bin/mine".into(), vec![], BTreeMap::new()).unwrap();
        a.remember_config(&mine.id, "model", "fast").unwrap();
        std::fs::set_permissions(d.path(), std::fs::Permissions::from_mode(0o555)).unwrap();
        let writable = std::fs::write(d.path().join("probe"), b"").is_ok();
        let results = (
            a.add_custom("Other".into(), "/bin/other".into(), vec![], BTreeMap::new()).is_err(),
            a.remember_config(&mine.id, "model", "slow").is_err(),
            a.hold(&mine.id, true).is_err(),
            a.remove(&mine.id).is_err(),
        );
        std::fs::set_permissions(d.path(), std::fs::Permissions::from_mode(0o755)).unwrap();
        if writable {
            return; // running as root
        }
        assert_eq!(results, (true, true, true, true));
        assert_eq!(a.list().len(), 1);
        assert!(!a.get(&mine.id).unwrap().install.held);
        assert_eq!(a.remembered_config(&mine.id)["model"], "fast");
    }

    #[cfg(unix)]
    #[test]
    fn files_that_cannot_be_moved_aside_do_not_block_the_start() {
        use std::os::unix::fs::PermissionsExt;
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("agents.json"), b"[{").unwrap();
        std::fs::write(d.path().join("agent-config.json"), b"nope").unwrap();
        std::fs::set_permissions(d.path(), std::fs::Permissions::from_mode(0o555)).unwrap();
        let writable = std::fs::write(d.path().join("probe"), b"").is_ok();
        let a = open(d.path());
        std::fs::set_permissions(d.path(), std::fs::Permissions::from_mode(0o755)).unwrap();
        if writable {
            return; // running as root
        }
        assert!(a.list().is_empty() && a.remembered_config("x").is_empty());
        assert_eq!(std::fs::read(d.path().join("agent-config.json")).unwrap(), b"nope");
        assert!(a.remember_config("x", "k", "v").is_err());
        assert_eq!(std::fs::read(d.path().join("agent-config.json")).unwrap(), b"nope");
        assert_eq!(crate::persist::take_problems(d.path()).len(), 2);
    }

    #[test]
    fn corrupt_files_no_longer_block_the_start() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("agents.json"), b"[{").unwrap();
        std::fs::write(d.path().join("agent-config.json"), b"nope").unwrap();
        let a = open(d.path());
        assert!(a.list().is_empty());
        assert!(a.remembered_config("x").is_empty());
        let moved = |p: &str| std::fs::read_dir(d.path()).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with(p)).count();
        assert_eq!((moved("agents.json.corrupt-"), moved("agent-config.json.corrupt-")), (1, 1));
    }
    use super::*;

    #[test]
    fn versions() {
        assert!(newer("1.10.0", "1.9.2"));
        assert!(newer("2.0.0", "1.99"));
        assert!(!newer("1.2.0", "1.2"), "trailing zeros do not count");
        assert!(!newer("1.2.3", "1.2.4"));
        assert!(newer("1.2.3", "1.2.3-beta.1"));
        assert!(!newer("1.2.3-beta.1", "1.2.3"));
        assert!(!newer("1.2.3+build.5", "1.2.3") && !newer("1.2.3", "1.2.3+build.5"), "build metadata is ignored");
        assert!(newer("1.2.4-beta.1", "1.2.3"), "a pre-release of a higher version is newer");
        assert!(newer("v1.3", "1.2.9"));
        assert!(newer("nightly-2", "nightly-1"), "unparsable and different");
        assert!(!newer("x", "x"));
        assert!(same_minor("1.2.3", "1.2.4") && !same_minor("1.2.3", "1.3.0") && same_minor("1.0", "1.0.1"));
    }

    #[test]
    fn pre_releases_compare_by_their_parts() {
        assert!(newer("1.2.3-beta.2", "1.2.3-beta.1"));
        assert!(!newer("1.2.3-beta.1", "1.2.3-beta.2"));
        assert!(!newer("1.2.3-beta.1", "v1.2.3-beta.1"), "equal");
        assert!(newer("1.2.3-rc.10", "1.2.3-rc.9"), "numeric parts compare as numbers");
        assert!(newer("1.2.3-beta", "1.2.3-alpha.9"), "words compare as text");
        assert!(newer("1.2.3-alpha.beta", "1.2.3-alpha.1"), "a word is higher than a number");
        assert!(newer("1.2.3-alpha.1", "1.2.3-alpha"), "more parts are higher when the rest is equal");
        assert!(newer("1.2.3-rc.1", "1.2-rc.0"), "trailing zeros do not count");
    }

    #[test]
    fn names() {
        assert_eq!(package_name("@agentclientprotocol/codex-acp@2.3.0"), "@agentclientprotocol/codex-acp");
        assert_eq!(package_name("left-pad"), "left-pad");
        assert_eq!(package_name("left-pad@1"), "left-pad");
        assert_eq!(python_name("fast-agent-mcp==0.3.1"), "fast-agent-mcp");
        assert_eq!(python_name("pkg[acp]>=1"), "pkg");
    }
}
