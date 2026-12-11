//! Verified, transactional Agent installs (ADR 0007): sha256 rules, conformance-checked upgrades,
//! rollback and hold. Offline: a file:// registry and archives that run the fake agent.
#![allow(clippy::unwrap_used, reason = "tests fail loudly")]

mod common;
use common::{fake_agent_bin, wait_until};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use harness_core::Harness;
use harness_core::api::{
    AgentInfo, AgentUpdate, AgentUpdateState, AgentUpdates, AppEvent, AutoInstall, Command, CommandResult, FrontendManifest, UpdateNotify, UpdatePrefs,
};
use harness_core::host::Options;
use sha2::{Digest, Sha256};

const BAD_PROTOCOL: &str = "@bad-protocol";
/// Writes its pid to `Env::hang_pid` and never answers, so its conformance check waits.
const HANGS: &str = "@hangs";
/// Runs the fake agent, except in a conformance check once `Env::hang_mark` exists: then `HANGS`.
const CHECK_HANGS_ONCE_MARKED: &str = "@check-hangs-once-marked";

struct Env {
    dir: tempfile::TempDir,
    h: Arc<Harness>,
}

impl Env {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let options = Options {
            registry_url: format!("file://{}", dir.path().join("registry.json").display()),
            agent_update_poll: Duration::from_millis(100),
            ..Default::default()
        };
        let h = Harness::with_options(dir.path().join("data"), vec![], options).unwrap();
        h.register_frontend(FrontendManifest { id: "chat".into(), name: "C".into(), version: "0".into(), instructions: None, frontend_tools: vec![] });
        Self { dir, h }
    }

    fn data(&self) -> PathBuf {
        self.dir.path().join("data")
    }

    fn hang_pid(&self) -> PathBuf {
        self.dir.path().join("hang.pid")
    }

    fn hang_mark(&self) -> PathBuf {
        self.dir.path().join("hang.mark")
    }

    /// Publishes `version` of `fake-acp`, whose binary runs the fake agent with `flags`.
    /// `listed_sha` false leaves the sha256 out of the registry. Returns the archive's sha256.
    async fn publish(&self, version: &str, flags: &str, listed_sha: bool) -> String {
        self.publish_as(&["fake-acp"], version, flags, listed_sha).await
    }

    /// `publish` for every Agent id in `ids`, all with the same archive.
    async fn publish_as(&self, ids: &[&str], version: &str, flags: &str, listed_sha: bool) -> String {
        let root = self.dir.path().join(format!("pkg-{version}"));
        let src = root.join("src/bin");
        std::fs::create_dir_all(&src).unwrap();
        let script = src.join("run");
        let body = if flags == HANGS {
            format!("echo $$ > '{}'\nexec sleep 600", self.hang_pid().display())
        } else if flags == CHECK_HANGS_ONCE_MARKED {
            // The check gives the Agent a HOME under its `harness-check-*` folder.
            format!(
                "if [ -e '{mark}' ]; then case \"$HOME\" in *harness-check-*) echo $$ > '{pid}'; exec sleep 600;; esac; fi\nexec '{bin}' \"$@\"",
                mark = self.hang_mark().display(),
                pid = self.hang_pid().display(),
                bin = fake_agent_bin().display()
            )
        } else if flags == BAD_PROTOCOL {
            // Answers `initialize` with protocol version 0 (the ACP crate does not let the fake agent).
            r#"read line; id=$(printf '%s' "$line" | sed -n 's/.*"id":\("[^"]*"\).*/\1/p'); printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":0,"agentCapabilities":{}}}\n' "$id"; sleep 10"#.to_owned()
        } else {
            format!("exec '{}' {flags} \"$@\"", fake_agent_bin().display())
        };
        std::fs::write(&script, format!("#!/bin/sh\n{body}\n")).unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        let tgz = root.join("fake.tar.gz");
        let ok = std::process::Command::new("tar").arg("-czf").arg(&tgz).arg("-C").arg(root.join("src")).arg("bin").status().unwrap();
        assert!(ok.success());
        let sha = format!("{:x}", Sha256::digest(std::fs::read(&tgz).unwrap()));
        let mut binary = serde_json::json!({ "archive": format!("file://{}", tgz.display()), "cmd": "./bin/run" });
        if listed_sha {
            binary["sha256"] = sha.clone().into();
        }
        let agents: Vec<_> = ids
            .iter()
            .map(|id| {
                serde_json::json!({
                    "id": id, "name": "Fake", "version": version,
                    "distribution": { "binary": { harness_core::toolchain::platform(): binary } }
                })
            })
            .collect();
        let index = serde_json::json!({ "version": "1.0.0", "agents": agents });
        std::fs::write(self.dir.path().join("registry.json"), serde_json::to_vec(&index).unwrap()).unwrap();
        self.h.execute(Command::ListRegistry { refresh: true }).await.unwrap();
        sha
    }

    async fn install(&self, allow_unverified: bool) -> Result<AgentInfo, String> {
        self.install_id("fake-acp", allow_unverified).await
    }

    async fn install_id(&self, id: &str, allow_unverified: bool) -> Result<AgentInfo, String> {
        match self.h.execute(Command::InstallAgent { registry_id: id.into(), allow_unverified }).await.map_err(|e| e.message)? {
            CommandResult::AgentInstalled { agent } => Ok(agent),
            _ => panic!(),
        }
    }

    async fn agent(&self) -> AgentInfo {
        let CommandResult::Agents { agents } = self.h.execute(Command::ListAgents).await.unwrap() else { panic!() };
        agents.into_iter().find(|a| a.id == "fake-acp").unwrap()
    }

    fn installed_dirs(&self) -> Vec<String> {
        let mut v: Vec<String> =
            std::fs::read_dir(self.data().join("agents/fake-acp")).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        v.sort();
        v
    }
}

fn exists(p: &Path) -> bool {
    p.exists()
}

#[tokio::test(flavor = "multi_thread")]
async fn install_records_hash_version_and_check() {
    let env = Env::new();
    let sha = env.publish("1.0.0", "", true).await;
    let a = env.install(false).await.unwrap();
    assert_eq!(a.version.as_deref(), Some("1.0.0"));
    assert_eq!(a.install.sha256.as_deref(), Some(sha.as_str()));
    assert!(!a.install.unverified && a.install.previous.is_none() && !a.install.held);
    let check = a.install.check.unwrap();
    assert!(check.passed && !check.auth_required, "{check:?}");
    assert_eq!(check.version.as_deref(), Some("1.0.0"));
    // Persisted with the record.
    assert_eq!(env.agent().await.install.sha256.as_deref(), Some(sha.as_str()));
}

#[tokio::test(flavor = "multi_thread")]
async fn archive_without_sha256_needs_an_explicit_allow() {
    let env = Env::new();
    let sha = env.publish("1.0.0", "", false).await;
    let err = env.install(false).await.unwrap_err();
    assert!(err.contains("cannot be verified"), "{err}");
    let coded = env.h.execute(Command::InstallAgent { registry_id: "fake-acp".into(), allow_unverified: false }).await.unwrap_err();
    assert_eq!(coded.code, harness_core::api::ErrorCode::PolicyDenied, "the UI asks before installing unverified");
    assert!(!exists(&env.data().join("agents/fake-acp/1.0.0")));
    let CommandResult::Agents { agents } = env.h.execute(Command::ListAgents).await.unwrap() else { panic!() };
    assert!(agents.is_empty());

    let a = env.install(true).await.unwrap();
    assert!(a.install.unverified);
    assert_eq!(a.install.sha256.as_deref(), Some(sha.as_str()), "the hash is computed even when the registry has none");
}

#[tokio::test(flavor = "multi_thread")]
async fn passing_upgrade_switches_and_keeps_only_the_previous() {
    let env = Env::new();
    env.publish("1.0.0", "", true).await;
    env.install(false).await.unwrap();
    env.publish("2.0.0", "--resume", true).await;
    let a = env.install(false).await.unwrap();
    assert_eq!(a.version.as_deref(), Some("2.0.0"));
    assert!(a.command.ends_with("agents/fake-acp/2.0.0/bin/run"), "{}", a.command);
    assert_eq!(a.install.previous.as_ref().map(|p| p.version.as_str()), Some("1.0.0"));
    assert_eq!(env.installed_dirs(), vec!["1.0.0", "2.0.0"]);

    env.publish("3.0.0", "", true).await;
    let a = env.install(false).await.unwrap();
    assert_eq!(a.install.previous.as_ref().map(|p| p.version.as_str()), Some("2.0.0"));
    assert_eq!(env.installed_dirs(), vec!["2.0.0", "3.0.0"], "older than the previous is removed");
}

#[tokio::test(flavor = "multi_thread")]
async fn failing_upgrade_keeps_the_old_version() {
    let env = Env::new();
    env.publish("1.0.0", "", true).await;
    env.install(false).await.unwrap();

    env.publish("2.0.0", BAD_PROTOCOL, true).await;
    let err = env.install(false).await.unwrap_err();
    assert!(err.contains("conformance check") && err.contains("protocol version"), "{err}");

    let a = env.agent().await;
    assert_eq!(a.version.as_deref(), Some("1.0.0"));
    assert_eq!(env.installed_dirs(), vec!["1.0.0"]);
    let check = a.install.check.unwrap();
    assert!(!check.passed);
    assert_eq!(check.version.as_deref(), Some("2.0.0"), "the refused update is reported");

    // A crash at startup reports the stderr tail.
    env.publish("2.0.1", "--exit", true).await;
    let err = env.install(false).await.unwrap_err();
    assert!(err.contains("exiting on purpose"), "{err}");
    assert_eq!(env.agent().await.version.as_deref(), Some("1.0.0"));
}

#[tokio::test(flavor = "multi_thread")]
async fn first_install_that_fails_the_check_is_not_installed() {
    let env = Env::new();
    env.publish("1.0.0", "--exit", true).await;
    assert!(env.install(false).await.is_err());
    let CommandResult::Agents { agents } = env.h.execute(Command::ListAgents).await.unwrap() else { panic!() };
    assert!(agents.is_empty());
    assert!(!exists(&env.data().join("agents/fake-acp/1.0.0")));
}

#[tokio::test(flavor = "multi_thread")]
async fn auth_required_passes_the_check() {
    let env = Env::new();
    env.publish("1.0.0", "--auth", true).await;
    let check = env.install(false).await.unwrap().install.check.unwrap();
    assert!(check.passed && check.auth_required, "{check:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn rollback_restores_the_previous_version_and_holds_it() {
    let env = Env::new();
    env.publish("1.0.0", "", true).await;
    env.install(false).await.unwrap();
    assert!(env.h.execute(Command::RollbackAgent { agent_id: "fake-acp".into() }).await.is_err(), "nothing to roll back to");
    env.publish("2.0.0", "", true).await;
    env.install(false).await.unwrap();

    let CommandResult::AgentInstalled { agent } = env.h.execute(Command::RollbackAgent { agent_id: "fake-acp".into() }).await.unwrap() else { panic!() };
    assert_eq!(agent.version.as_deref(), Some("1.0.0"));
    assert!(agent.command.ends_with("agents/fake-acp/1.0.0/bin/run"), "{}", agent.command);
    assert!(agent.install.held);
    assert_eq!(agent.install.previous.as_ref().map(|p| p.version.as_str()), Some("2.0.0"));
    assert_eq!(env.agent().await.version.as_deref(), Some("1.0.0"), "persisted");

    // Held, so the registry's 2.0.0 is not installed until released; then it is, again.
    let err = env.install(false).await.unwrap_err();
    assert!(err.contains("held"), "{err}");
    env.h.execute(Command::HoldAgentVersion { agent_id: "fake-acp".into(), hold: false }).await.unwrap();
    assert_eq!(env.install(false).await.unwrap().version.as_deref(), Some("2.0.0"));
}

#[tokio::test(flavor = "multi_thread")]
async fn hold_blocks_updates() {
    let env = Env::new();
    env.publish("1.0.0", "", true).await;
    env.install(false).await.unwrap();
    let CommandResult::AgentInstalled { agent } = env.h.execute(Command::HoldAgentVersion { agent_id: "fake-acp".into(), hold: true }).await.unwrap() else {
        panic!()
    };
    assert!(agent.install.held);
    env.publish("2.0.0", "", true).await;
    let err = env.install(false).await.unwrap_err();
    assert!(err.contains("held at v1.0.0"), "{err}");
    assert_eq!(env.agent().await.version.as_deref(), Some("1.0.0"));
    assert_eq!(env.installed_dirs(), vec!["1.0.0"]);
    assert!(env.h.execute(Command::HoldAgentVersion { agent_id: "nope".into(), hold: true }).await.is_err());
}

type Seen = Arc<parking_lot::Mutex<Vec<(AgentUpdates, Option<UpdateNotify>)>>>;

impl Env {
    /// Every `AgentUpdatesChanged` from now on.
    fn watch(&self) -> Seen {
        let seen: Seen = Default::default();
        let log = seen.clone();
        self.h.subscribe_app(Box::new(move |e| {
            if let AppEvent::AgentUpdatesChanged { updates, announce } = e {
                log.lock().push((updates.clone(), *announce));
            }
            true
        }));
        seen
    }

    async fn updates(&self, cmd: Command) -> AgentUpdates {
        let CommandResult::AgentUpdates { updates } = self.h.execute(cmd).await.unwrap() else { panic!() };
        updates
    }

    async fn check(&self) -> AgentUpdates {
        self.updates(Command::CheckAgentUpdates).await
    }

    async fn update(&self) -> Option<AgentUpdate> {
        self.update_of("fake-acp").await
    }

    async fn update_of(&self, id: &str) -> Option<AgentUpdate> {
        self.updates(Command::GetAgentUpdates).await.updates.into_iter().find(|u| u.agent_id == id)
    }

    async fn prefs(&self, auto_install: AutoInstall) {
        self.updates(Command::SetAgentUpdatePrefs { prefs: UpdatePrefs { auto_install, ..Default::default() } }).await;
    }

    /// Waits until the update state of `fake-acp` matches.
    async fn wait_state(&self, what: &str, f: impl Fn(&AgentUpdateState) -> bool) {
        self.wait_state_of("fake-acp", what, f).await;
    }

    async fn wait_state_of(&self, id: &str, what: &str, f: impl Fn(&AgentUpdateState) -> bool) {
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        loop {
            if self.update_of(id).await.is_some_and(|u| f(&u.state)) {
                return;
            }
            assert!(std::time::Instant::now() < deadline, "timed out waiting for {what}: {:?}", self.update_of(id).await);
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    async fn session(&self) -> String {
        let folder = self.dir.path().join("work");
        std::fs::create_dir_all(&folder).unwrap();
        let cmd = Command::CreateSession {
            folder: folder.display().to_string(),
            agent_id: "fake-acp".into(),
            frontend_id: "chat".into(),
            title: None,
            branch: None,
            worktree: false,
            new_branch: None,
            pr: None,
            mcp_servers: vec![],
            task: None,
            account_id: None,
        };
        let CommandResult::SessionCreated { session_id } = self.h.execute(cmd).await.unwrap() else { panic!() };
        session_id
    }

    /// Starts a Turn that works until `gate` exists.
    async fn work(&self, sid: &str, gate: &Path) {
        let text = format!("gated {}", gate.display());
        self.h
            .execute(Command::Prompt {
                session_id: sid.into(),
                thread_id: None,
                text,
                attachments: vec![],
                comment_ids: vec![],
                voice_recording_ids: vec![],
                voice_excluded: vec![],
            })
            .await
            .unwrap();
        wait_until("the session works", Duration::from_secs(20), || self.h.busy_sessions() == 1).await;
    }
}

fn announces(seen: &Seen) -> Vec<UpdateNotify> {
    seen.lock().iter().filter_map(|(_, a)| *a).collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_check_finds_a_newer_version_and_announces_it_once() {
    let env = Env::new();
    env.publish("1.0.0", "", true).await;
    env.install(false).await.unwrap();
    let seen = env.watch();
    let none = env.check().await;
    assert!(none.updates.is_empty() && none.checked_ms.is_some() && none.error.is_none(), "{none:?}");

    env.publish("2.0.0", "", true).await;
    let found = env.check().await;
    let u = &found.updates[0];
    assert_eq!((u.current.as_str(), u.latest.as_str(), &u.state, u.patch), ("1.0.0", "2.0.0", &AgentUpdateState::Available, false));
    assert_eq!(announces(&seen), vec![UpdateNotify::BadgeToast]);
    env.check().await;
    assert_eq!(announces(&seen).len(), 1, "the same update is announced once");
    assert!(env.data().join("agent-state.json").exists());

    env.publish("3.0.0", "", true).await;
    env.check().await;
    assert_eq!(announces(&seen).len(), 2, "a newer version is announced again");
    assert_eq!(env.agent().await.version.as_deref(), Some("1.0.0"), "nothing installs on its own by default");
}

#[tokio::test(flavor = "multi_thread")]
async fn held_skipped_and_later_updates_are_not_announced() {
    let env = Env::new();
    env.publish("1.0.0", "", true).await;
    env.install(false).await.unwrap();
    env.h.execute(Command::HoldAgentVersion { agent_id: "fake-acp".into(), hold: true }).await.unwrap();
    let seen = env.watch();
    env.publish("2.0.0", "", true).await;
    assert!(env.check().await.updates[0].held);
    assert!(announces(&seen).is_empty(), "held");

    env.h.execute(Command::HoldAgentVersion { agent_id: "fake-acp".into(), hold: false }).await.unwrap();
    let skipped = env.updates(Command::SkipAgentVersion { agent_id: "fake-acp".into(), version: "2.0.0".into(), skip: true }).await;
    assert!(skipped.updates[0].skipped);
    assert_eq!(skipped.skipped["fake-acp"], vec!["2.0.0"]);
    env.check().await;
    assert!(announces(&seen).is_empty(), "skipped");

    env.updates(Command::SkipAgentVersion { agent_id: "fake-acp".into(), version: "2.0.0".into(), skip: false }).await;
    env.check().await;
    assert_eq!(announces(&seen).len(), 1, "unskipped");

    let later = env.updates(Command::DismissAgentUpdates { agent_ids: vec!["fake-acp".into()] }).await;
    assert!(later.updates[0].later);
    env.check().await;
    assert_eq!(announces(&seen).len(), 1, "put off");

    env.publish("3.0.0", "", true).await;
    let newer = env.check().await;
    assert!(!newer.updates[0].later, "Later holds for 2.0.0 only");
    assert_eq!(announces(&seen).len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failed_update_keeps_the_version_and_is_not_tried_again_on_its_own() {
    let env = Env::new();
    env.publish("1.0.0", "", true).await;
    env.install(false).await.unwrap();
    env.prefs(AutoInstall::All).await;
    env.publish("2.0.0", BAD_PROTOCOL, true).await;
    env.check().await;
    env.wait_state("failed", |s| matches!(s, AgentUpdateState::Failed { .. })).await;
    let Some(AgentUpdate { state: AgentUpdateState::Failed { error }, .. }) = env.update().await else { panic!() };
    assert!(error.contains("protocol version"), "{error}");
    assert_eq!(env.agent().await.version.as_deref(), Some("1.0.0"));

    let seen = env.watch();
    let again = env.check().await;
    assert!(matches!(again.updates[0].state, AgentUpdateState::Failed { .. }), "{again:?}");
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!seen.lock().iter().any(|(u, _)| u.updates.iter().any(|u| matches!(u.state, AgentUpdateState::Downloading { .. }))), "not tried again");
    let state: serde_json::Value = serde_json::from_slice(&std::fs::read(env.data().join("agent-state.json")).unwrap()).unwrap();
    assert_eq!(state["failed"]["fake-acp"], "2.0.0");
}

#[tokio::test(flavor = "multi_thread")]
async fn auto_install_of_patches_skips_a_minor_update() {
    let env = Env::new();
    env.publish("1.2.3", "", true).await;
    env.install(false).await.unwrap();
    env.prefs(AutoInstall::Patch).await;
    env.publish("1.2.4", "", true).await;
    env.check().await;
    env.wait_state("updated", |s| *s == AgentUpdateState::Updated).await;
    let u = env.update().await.unwrap();
    assert_eq!((u.current.as_str(), u.latest.as_str()), ("1.2.3", "1.2.4"));
    assert_eq!(env.agent().await.version.as_deref(), Some("1.2.4"));

    env.publish("1.3.0", "", true).await;
    env.check().await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(env.update().await.unwrap().state, AgentUpdateState::Available);
    assert_eq!(env.agent().await.version.as_deref(), Some("1.2.4"));
}

#[tokio::test(flavor = "multi_thread")]
async fn update_waits_for_working_sessions_unless_now_and_keeps_files_in_use() {
    let env = Env::new();
    env.publish("1.0.0", "", true).await;
    env.install(false).await.unwrap();
    let sid = env.session().await;
    let gate = env.dir.path().join("gate");
    env.work(&sid, &gate).await;

    env.publish("2.0.0", "", true).await;
    let queued = env.updates(Command::UpdateAgents { agent_ids: vec!["fake-acp".into()], now: false }).await;
    assert_eq!(queued.updates[0].state, AgentUpdateState::Waiting { sessions: 1 });
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert_eq!(env.update().await.unwrap().state, AgentUpdateState::Waiting { sessions: 1 });
    assert_eq!(env.agent().await.version.as_deref(), Some("1.0.0"));
    std::fs::write(&gate, b"").unwrap();
    env.wait_state("updated after the turn", |s| *s == AgentUpdateState::Updated).await;
    assert_eq!(env.agent().await.version.as_deref(), Some("2.0.0"));

    // The Agent process still runs v1.0.0; `now` does not wait for its Turn.
    let gate2 = env.dir.path().join("gate2");
    env.work(&sid, &gate2).await;
    env.publish("3.0.0", "", true).await;
    env.updates(Command::UpdateAgents { agent_ids: vec!["fake-acp".into()], now: true }).await;
    wait_until("3.0.0 installed", Duration::from_secs(30), || {
        std::fs::read_to_string(env.data().join("agents.json")).unwrap_or_default().contains("\"3.0.0\"")
    })
    .await;
    assert_eq!(env.h.busy_sessions(), 1, "installed while the Session works");
    assert_eq!(env.installed_dirs(), vec!["1.0.0", "2.0.0", "3.0.0"], "the running version is kept");

    std::fs::write(&gate2, b"").unwrap();
    // Delete only after the Turn ends: a Turn still writing into the Session dir races `remove_dir_all`.
    wait_until("the Turn ends", Duration::from_secs(20), || env.h.busy_sessions() == 0).await;
    env.h.execute(Command::DeleteSession { session_id: sid, force: true }).await.unwrap();
    wait_until("the unused version is removed", Duration::from_secs(20), || env.installed_dirs() == vec!["2.0.0", "3.0.0"]).await;
}

/// Whether process `pid` runs (a zombie waiting to be reaped does not count).
fn running(pid: &str) -> bool {
    let out = std::process::Command::new("ps").args(["-o", "stat=", "-p", pid]).output().unwrap();
    let stat = String::from_utf8_lossy(&out.stdout);
    !stat.trim().is_empty() && !stat.trim().starts_with('Z')
}

#[tokio::test(flavor = "multi_thread")]
async fn quit_stops_an_update_in_flight() {
    let env = Env::new();
    env.publish("1.0.0", "", true).await;
    env.install(false).await.unwrap();
    env.publish("2.0.0", HANGS, true).await;
    env.updates(Command::UpdateAgents { agent_ids: vec!["fake-acp".into()], now: true }).await;
    wait_until("the new version's check runs", Duration::from_secs(30), || std::fs::read_to_string(env.hang_pid()).is_ok_and(|p| p.ends_with('\n'))).await;
    let pid = std::fs::read_to_string(env.hang_pid()).unwrap().trim().to_owned();
    assert!(running(&pid));

    let started = std::time::Instant::now();
    env.h.shutdown().await;
    assert!(started.elapsed() <= env.h.shutdown_timeout() + Duration::from_secs(1), "took {:?}", started.elapsed());
    wait_until("the check's Agent is gone", Duration::from_secs(5), || !running(&pid)).await;
    assert_eq!(env.installed_dirs(), vec!["1.0.0"], "the half-done version is removed");
    let installed = std::fs::read_to_string(env.data().join("agents.json")).unwrap();
    assert!(installed.contains("\"1.0.0\"") && !installed.contains("\"2.0.0\""), "{installed}");
    let state = std::fs::read_to_string(env.data().join("agent-state.json")).unwrap_or_default();
    assert!(!state.contains("2.0.0"), "a stopped update is not recorded as failed: {state}");
}

#[tokio::test(flavor = "multi_thread")]
async fn quit_during_the_check_of_a_reused_version_keeps_its_files() {
    let env = Env::new();
    env.publish("1.0.0", "", true).await;
    env.install(false).await.unwrap();
    env.publish("2.0.0", CHECK_HANGS_ONCE_MARKED, true).await;
    env.install(false).await.unwrap();
    let sid = env.session().await;
    env.work(&sid, &env.dir.path().join("gate")).await;
    // Back to 1.0.0 while the Session's process runs 2.0.0: reinstalling 2.0.0 reuses its files.
    env.h.execute(Command::RollbackAgent { agent_id: "fake-acp".into() }).await.unwrap();
    env.h.execute(Command::HoldAgentVersion { agent_id: "fake-acp".into(), hold: false }).await.unwrap();
    std::fs::write(env.hang_mark(), b"").unwrap();
    let h = env.h.clone();
    let install = tokio::spawn(async move { h.execute(Command::InstallAgent { registry_id: "fake-acp".into(), allow_unverified: false }).await });
    wait_until("the reused version's check runs", Duration::from_secs(30), || std::fs::read_to_string(env.hang_pid()).is_ok_and(|p| p.ends_with('\n'))).await;

    env.h.shutdown().await;
    assert!(install.await.unwrap().is_err());
    assert!(exists(&env.data().join("agents/fake-acp/2.0.0/bin/run")), "the rollback files stay after the Session's process exits");
    let installed = std::fs::read_to_string(env.data().join("agents.json")).unwrap();
    assert!(installed.contains("\"2.0.0\""), "2.0.0 is still the rollback target: {installed}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_waiting_update_does_not_hold_up_the_ones_queued_after_it() {
    let env = Env::new();
    env.publish_as(&["fake-acp", "fake-b"], "1.0.0", "", true).await;
    env.install(false).await.unwrap();
    env.install_id("fake-b", false).await.unwrap();
    let sid = env.session().await;
    let gate = env.dir.path().join("gate");
    env.work(&sid, &gate).await;

    env.publish_as(&["fake-acp", "fake-b"], "2.0.0", "", true).await;
    env.updates(Command::UpdateAgents { agent_ids: vec!["fake-acp".into(), "fake-b".into()], now: false }).await;
    env.wait_state_of("fake-b", "fake-b updated", |s| *s == AgentUpdateState::Updated).await;
    assert_eq!(env.update().await.unwrap().state, AgentUpdateState::Waiting { sessions: 1 }, "still waits for its Session");
    assert_eq!(env.agent().await.version.as_deref(), Some("1.0.0"));

    // `now` behind a waiting job runs too.
    env.publish_as(&["fake-acp", "fake-b"], "3.0.0", "", true).await;
    env.updates(Command::UpdateAgents { agent_ids: vec!["fake-b".into()], now: true }).await;
    wait_until("fake-b 3.0.0 installed", Duration::from_secs(30), || {
        std::fs::read_to_string(env.data().join("agents.json")).unwrap_or_default().contains("fake-b/3.0.0/")
    })
    .await;
    assert_eq!(env.update().await.unwrap().state, AgentUpdateState::Waiting { sessions: 1 });

    std::fs::write(&gate, b"").unwrap();
    env.wait_state("fake-acp updated after the turn", |s| *s == AgentUpdateState::Updated).await;
    wait_until("the Turn ends", Duration::from_secs(20), || env.h.busy_sessions() == 0).await;
    env.h.execute(Command::DeleteSession { session_id: sid, force: true }).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_hold_set_after_queueing_drops_the_update_and_is_not_a_failure() {
    let env = Env::new();
    env.publish("1.0.0", "", true).await;
    env.install(false).await.unwrap();
    let sid = env.session().await;
    let gate = env.dir.path().join("gate");
    env.work(&sid, &gate).await;
    env.publish("2.0.0", "", true).await;
    let queued = env.updates(Command::UpdateAgents { agent_ids: vec!["fake-acp".into()], now: false }).await;
    assert_eq!(queued.updates[0].state, AgentUpdateState::Waiting { sessions: 1 });

    env.h.execute(Command::HoldAgentVersion { agent_id: "fake-acp".into(), hold: true }).await.unwrap();
    std::fs::write(&gate, b"").unwrap();
    wait_until("the Turn ends", Duration::from_secs(20), || env.h.busy_sessions() == 0).await;
    env.wait_state("available again", |s| *s == AgentUpdateState::Available).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    let u = env.update().await.unwrap();
    assert_eq!((&u.state, u.held), (&AgentUpdateState::Available, true));
    assert_eq!(env.agent().await.version.as_deref(), Some("1.0.0"));
    let state: serde_json::Value = serde_json::from_slice(&std::fs::read(env.data().join("agent-state.json")).unwrap_or_else(|_| b"{}".to_vec())).unwrap();
    assert!(state["failed"].get("fake-acp").is_none(), "{state}");

    // Released: installs on its own again.
    env.h.execute(Command::HoldAgentVersion { agent_id: "fake-acp".into(), hold: false }).await.unwrap();
    env.prefs(AutoInstall::All).await;
    env.check().await;
    env.wait_state("updated", |s| *s == AgentUpdateState::Updated).await;
    assert_eq!(env.agent().await.version.as_deref(), Some("2.0.0"));
    env.h.execute(Command::DeleteSession { session_id: sid, force: true }).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn reinstalling_a_version_running_processes_use_keeps_its_files() {
    let env = Env::new();
    env.publish("1.0.0", "", true).await;
    env.install(false).await.unwrap();
    env.publish("2.0.0", "", true).await;
    env.install(false).await.unwrap();
    let sid = env.session().await;
    let gate = env.dir.path().join("gate");
    env.work(&sid, &gate).await;

    // Back to 1.0.0 while the Session's process runs 2.0.0; then the registry's 2.0.0 again.
    env.h.execute(Command::RollbackAgent { agent_id: "fake-acp".into() }).await.unwrap();
    env.h.execute(Command::HoldAgentVersion { agent_id: "fake-acp".into(), hold: false }).await.unwrap();
    let marker = env.data().join("agents/fake-acp/2.0.0/marker");
    std::fs::write(&marker, b"").unwrap();
    let a = env.install(false).await.unwrap();
    assert_eq!(a.version.as_deref(), Some("2.0.0"));
    assert!(a.command.ends_with("agents/fake-acp/2.0.0/bin/run"), "{}", a.command);
    assert_eq!(a.install.previous.as_ref().map(|p| p.version.as_str()), Some("1.0.0"));
    assert!(marker.exists(), "the files in use were not removed");
    assert_eq!(env.installed_dirs(), vec!["1.0.0", "2.0.0"]);

    std::fs::write(&gate, b"").unwrap();
    wait_until("the Turn ends", Duration::from_secs(20), || env.h.busy_sessions() == 0).await;
    env.h.execute(Command::DeleteSession { session_id: sid, force: true }).await.unwrap();
    assert!(exists(&env.data().join("agents/fake-acp/2.0.0/bin/run")), "the current version stays after its process exits");
}
