//! ACP Registry installs, Custom Agents and Agent auth, offline (file:// registry and archives).
#![allow(clippy::unwrap_used, reason = "tests fail loudly")]

mod common;
use common::fake_agent_bin;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use harness_core::Harness;
use harness_core::api::{AgentInfo, AgentProcessInfo, AgentSource, AuthOutcome, Command, CommandResult, EnvVar, Event, EventKind, FrontendManifest};
use harness_core::host::Options;
use sha2::{Digest, Sha256};

fn harness(data: &Path, registry: &Path, fixed: Vec<AgentInfo>) -> Arc<Harness> {
    let options = Options {
        registry_url: format!("file://{}", registry.display()),
        agent_secrets: Box::new(harness_core::library::MemorySecrets::default()),
        ..Default::default()
    };
    let h = Harness::with_options(data.to_owned(), fixed, options).unwrap();
    h.register_frontend(FrontendManifest { id: "chat".into(), name: "C".into(), version: "0".into(), instructions: None, frontend_tools: vec![] });
    h
}

/// A tar.gz holding `bin/run`, a script that execs the fake agent with `flags`; returns its sha256.
fn archive(dir: &Path, flags: &str) -> (PathBuf, String) {
    let src = dir.join("src/bin");
    std::fs::create_dir_all(&src).unwrap();
    let script = src.join("run");
    std::fs::write(&script, format!("#!/bin/sh\nexec '{}' {flags} \"$@\"\n", fake_agent_bin().display())).unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    let tgz = dir.join("fake.tar.gz");
    let ok = std::process::Command::new("tar").arg("-czf").arg(&tgz).arg("-C").arg(dir.join("src")).arg("bin").status().unwrap();
    assert!(ok.success());
    let sha = format!("{:x}", Sha256::digest(std::fs::read(&tgz).unwrap()));
    (tgz, sha)
}

fn registry(dir: &Path, tgz: &Path, sha: &str) -> PathBuf {
    let platform = harness_core::toolchain::platform();
    let index = serde_json::json!({
        "version": "1.0.0",
        "agents": [
            {
                "id": "fake-acp", "name": "Fake", "version": "1.2.3", "description": "scripted",
                "distribution": { "binary": { platform: { "archive": format!("file://{}", tgz.display()), "sha256": sha, "cmd": "./bin/run", "args": ["--resume"] } } }
            },
            { "id": "npm-only", "name": "Npm", "version": "0.1.0", "distribution": { "npx": { "package": "npm-only@0.1.0" } } },
            { "id": "linux-only", "name": "Linux", "version": "0.1.0", "distribution": { "binary": { "linux-x86_64": { "archive": "https://x/y.tgz", "cmd": "./y" } } } },
            { "id": "broken", "name": 42 }
        ]
    });
    let path = dir.join("registry.json");
    std::fs::write(&path, serde_json::to_vec(&index).unwrap()).unwrap();
    path
}

fn events(h: &Harness, sid: &str) -> Vec<Event> {
    h.session_events(sid).unwrap()
}

async fn create(h: &Harness, folder: &Path, agent_id: &str) -> String {
    let cmd = Command::CreateSession {
        folder: folder.display().to_string(),
        agent_id: agent_id.into(),
        frontend_id: "chat".into(),
        title: None,
        branch: None,
        worktree: false,
        new_branch: None,
        pr: None,
        mcp_servers: vec![],
        task: None,
    };
    let CommandResult::SessionCreated { session_id } = h.execute(cmd).await.unwrap() else { panic!() };
    session_id
}

async fn turn_ends(h: &Harness, sid: &str, text: &str) -> Result<(), String> {
    let before = events(h, sid).len();
    h.execute(Command::Prompt { session_id: sid.into(), thread_id: None, text: text.into(), attachments: vec![], comment_ids: vec![] })
        .await
        .map_err(|e| e.message)?;
    for _ in 0..400 {
        if events(h, sid)[before..].iter().any(|e| matches!(e.kind, EventKind::TurnEnded { .. })) {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("turn did not end");
}

#[tokio::test(flavor = "multi_thread")]
async fn registry_binary_install_runs_and_survives_restart() {
    let dir = tempfile::tempdir().unwrap();
    let (tgz, sha) = archive(dir.path(), "");
    let reg = registry(dir.path(), &tgz, &sha);
    let data = dir.path().join("data");
    let h = harness(&data, &reg, vec![]);

    let CommandResult::Registry { agents } = h.execute(Command::ListRegistry { refresh: true }).await.unwrap() else { panic!() };
    let methods: Vec<_> = agents.iter().map(|a| (a.id.as_str(), a.install_method.as_deref())).collect();
    assert_eq!(methods, vec![("fake-acp", Some("binary")), ("npm-only", Some("npx")), ("linux-only", None)], "unparseable entries are skipped");

    let CommandResult::AgentInstalled { agent } = h.execute(Command::InstallAgent { registry_id: "fake-acp".into(), allow_unverified: false }).await.unwrap()
    else {
        panic!()
    };
    assert_eq!((agent.version.as_deref(), &agent.source), (Some("1.2.3"), &AgentSource::Registry { registry_id: "fake-acp".into() }));
    assert!(agent.command.ends_with("agents/fake-acp/1.2.3/bin/run"), "{}", agent.command);

    let sid = create(&h, dir.path(), "fake-acp").await;
    turn_ends(&h, &sid, "hi").await.unwrap();

    // Persisted: a new Harness on the same data dir lists it and the registry marks it installed.
    drop(h);
    let h2 = harness(&data, &reg, vec![]);
    let CommandResult::Agents { agents } = h2.execute(Command::ListAgents).await.unwrap() else { panic!() };
    assert_eq!(agents.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), vec!["fake-acp"]);
    let CommandResult::Registry { agents } = h2.execute(Command::ListRegistry { refresh: false }).await.unwrap() else { panic!() };
    assert_eq!(agents[0].installed_version.as_deref(), Some("1.2.3"));

    h2.execute(Command::RemoveAgent { agent_id: "fake-acp".into() }).await.unwrap();
    assert!(!data.join("agents/fake-acp").exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn checksum_mismatch_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let (tgz, _) = archive(dir.path(), "");
    let reg = registry(dir.path(), &tgz, &"0".repeat(64));
    let data = dir.path().join("data");
    let h = harness(&data, &reg, vec![]);
    let err = h.execute(Command::InstallAgent { registry_id: "fake-acp".into(), allow_unverified: false }).await.unwrap_err();
    assert!(err.message.contains("checksum mismatch"), "{err}");
    let CommandResult::Agents { agents } = h.execute(Command::ListAgents).await.unwrap() else { panic!() };
    assert!(agents.is_empty());
    assert!(!data.join("agents/fake-acp/1.2.3").exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn custom_agent_with_env() {
    let dir = tempfile::tempdir().unwrap();
    let reg = dir.path().join("none.json");
    let h = harness(&dir.path().join("data"), &reg, vec![]);
    let cmd = Command::AddCustomAgent {
        name: "My Fake".into(),
        command: fake_agent_bin().display().to_string(),
        args: vec!["--resume".into()],
        env: [("FAKE_VAR".to_owned(), "1".to_owned())].into(),
    };
    let CommandResult::AgentInstalled { agent } = h.execute(cmd.clone()).await.unwrap() else { panic!() };
    assert_eq!((agent.id.as_str(), agent.source.clone()), ("custom-my-fake", AgentSource::Custom));
    assert!(h.execute(cmd).await.is_err(), "duplicate id");
    let sid = create(&h, dir.path(), "custom-my-fake").await;
    turn_ends(&h, &sid, "hi").await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn auth_required_until_the_user_signs_in() {
    let dir = tempfile::tempdir().unwrap();
    let fake = AgentInfo {
        id: "fake".into(),
        name: "Fake".into(),
        command: fake_agent_bin().display().to_string(),
        args: vec!["--auth".into()],
        env: Default::default(),
        source: AgentSource::Custom,
        version: None,
        icon: None,
        install: Default::default(),
    };
    let h = harness(&dir.path().join("data"), &dir.path().join("none.json"), vec![fake]);
    let sid = create(&h, dir.path(), "fake").await;

    let err = turn_ends(&h, &sid, "hi").await.unwrap_err();
    assert!(err.contains("sign in"), "{err}");
    let methods = events(&h, &sid).into_iter().find_map(|e| match e.kind {
        EventKind::AuthRequired { methods, .. } => Some(methods),
        _ => None,
    });
    let methods = methods.expect("AuthRequired");
    assert_eq!(methods.iter().map(|m| (m.id.as_str(), m.kind.as_str())).collect::<Vec<_>>(), vec![("login", "agent"), ("tui", "terminal")]);
    assert!(events(&h, &sid).iter().all(|e| !matches!(e.kind, EventKind::ThreadReadOnly { .. })));

    assert!(h.execute(Command::Authenticate { session_id: sid.clone(), method_id: "nope".into() }).await.is_err());
    h.execute(Command::Authenticate { session_id: sid.clone(), method_id: "login".into() }).await.unwrap();
    turn_ends(&h, &sid, "hi").await.unwrap();
}

fn fake_with(args: &[&str]) -> AgentInfo {
    AgentInfo {
        id: "fake".into(),
        name: "Fake".into(),
        command: fake_agent_bin().display().to_string(),
        args: args.iter().map(|a| (*a).to_owned()).collect(),
        env: Default::default(),
        source: AgentSource::Custom,
        version: None,
        icon: None,
        install: Default::default(),
    }
}

/// Runs the `tui` terminal method in a Terminal tab and waits for its `AuthFinished`.
async fn sign_in_in_terminal(h: &Harness, sid: &str) -> (AuthOutcome, Option<u32>, String) {
    let cmd = Command::AuthInTerminal { session_id: sid.into(), thread_id: None, method_id: "tui".into() };
    let CommandResult::TerminalOpened { terminal_id } = h.execute(cmd).await.unwrap() else { panic!() };
    let CommandResult::Terminals { terminals } = h.execute(Command::ListTerminals { session_id: sid.into() }).await.unwrap() else { panic!() };
    assert!(terminals.iter().any(|t| t.id == terminal_id && t.title == "Sign in: Log in in a terminal"), "{terminals:?}");
    for _ in 0..400 {
        let found = events(h, sid).into_iter().find_map(|e| match e.kind {
            EventKind::AuthFinished { outcome, exit_code, method_name, .. } => Some((outcome, exit_code, method_name)),
            _ => None,
        });
        if let Some(f) = found {
            return f;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("no AuthFinished");
}

#[tokio::test(flavor = "multi_thread")]
async fn signing_in_in_a_terminal_tab_restarts_the_agent() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("credentials");
    let flag = format!("--auth-file={}", file.display());
    let h = harness(&dir.path().join("data"), &dir.path().join("none.json"), vec![fake_with(&["--auth", &flag])]);
    let sid = create(&h, dir.path(), "fake").await;
    assert!(turn_ends(&h, &sid, "hi").await.is_err());

    let (outcome, code, name) = sign_in_in_terminal(&h, &sid).await;
    assert_eq!((outcome, code, name.as_str()), (AuthOutcome::SignedIn, Some(0), "Log in in a terminal"));
    assert!(file.exists(), "the login ran with the Agent's launch plus the method's args");
    // The process that refused was replaced: the next one is signed in.
    turn_ends(&h, &sid, "hi").await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failed_terminal_sign_in_is_reported() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("credentials");
    let flag = format!("--auth-file={}", file.display());
    let h = harness(&dir.path().join("data"), &dir.path().join("none.json"), vec![fake_with(&["--auth", &flag, "--login-exit=3"])]);
    let sid = create(&h, dir.path(), "fake").await;
    assert!(turn_ends(&h, &sid, "hi").await.is_err());
    let (outcome, code, _) = sign_in_in_terminal(&h, &sid).await;
    assert_eq!((outcome, code), (AuthOutcome::Failed, Some(3)));
    assert!(!file.exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_without_a_distribution_for_this_machine_is_unavailable() {
    use harness_core::api::ErrorCode;
    let dir = tempfile::tempdir().unwrap();
    let (tgz, sha) = archive(dir.path(), "");
    let h = harness(&dir.path().join("data"), &registry(dir.path(), &tgz, &sha), vec![]);
    let e = h.execute(Command::InstallAgent { registry_id: "linux-only".into(), allow_unverified: false }).await.unwrap_err();
    assert_eq!(e.code, ErrorCode::AgentUnavailable, "{e}");
    let e = h.execute(Command::InstallAgent { registry_id: "not-listed".into(), allow_unverified: false }).await.unwrap_err();
    assert_eq!(e.code, ErrorCode::NotFound, "{e}");
}

/// The Agent's text of the Turn `text` starts.
async fn reply(h: &Harness, sid: &str, text: &str) -> String {
    let before = events(h, sid).len();
    turn_ends(h, sid, text).await.unwrap();
    events(h, sid)[before..]
        .iter()
        .filter_map(|e| match &e.kind {
            EventKind::AgentMessageChunk { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

fn var(name: &str, value: &str, secret: bool) -> EnvVar {
    EnvVar { name: name.into(), value: value.into(), secret, account: None }
}

async fn set_env(h: &Harness, env: Vec<EnvVar>, secrets: &[(&str, &str)]) {
    let secrets = secrets.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect();
    h.execute(Command::SetAgentEnv { agent_id: "fake".into(), env, secrets }).await.unwrap();
}

async fn processes(h: &Harness) -> Vec<AgentProcessInfo> {
    let CommandResult::AgentProcesses { processes } = h.execute(Command::ListAgentProcesses { agent_id: Some("fake".into()) }).await.unwrap() else { panic!() };
    processes
}

#[tokio::test(flavor = "multi_thread")]
async fn user_env_overrides_quirk_and_spec_env_and_secrets_stay_out_of_argv() {
    let dir = tempfile::tempdir().unwrap();
    let mut fake = fake_with(&["--resume"]);
    fake.env = [("SPEC_VAR".to_owned(), "spec".to_owned()), ("ONLY_SPEC".to_owned(), "1".to_owned())].into();
    let h = harness(&dir.path().join("data"), &dir.path().join("none.json"), vec![fake]);
    let secret = format!("s3cret-{}", uuid::Uuid::now_v7());
    let env = vec![var("CLAUDE_CODE_ENABLE_TODO_TOOLS", "0", false), var("SPEC_VAR", "row", false), var("TOKEN", "", true)];
    set_env(&h, env, &[("*/TOKEN", &secret)]).await;
    let CommandResult::AgentSettings { settings } = h.execute(Command::GetAgentSettings { agent_id: "fake".into() }).await.unwrap() else { panic!() };
    assert!(settings.env.iter().any(|r| r.name == "TOKEN" && r.secret && r.has_value && r.value.is_empty()));
    assert_eq!(settings.harness_env.get("CLAUDE_CODE_ENABLE_TODO_TOOLS").map(String::as_str), Some("1"));
    assert_eq!(settings.spec_env.get("SPEC_VAR").map(String::as_str), Some("spec"));
    assert!(!std::fs::read_to_string(dir.path().join("data/agent-settings.json")).unwrap().contains(&secret));

    let sid = create(&h, dir.path(), "fake").await;
    let got = reply(&h, &sid, "env CLAUDE_CODE_ENABLE_TODO_TOOLS,SPEC_VAR,ONLY_SPEC,TOKEN").await;
    assert_eq!(got, format!("env: CLAUDE_CODE_ENABLE_TODO_TOOLS=0 SPEC_VAR=row ONLY_SPEC=1 TOKEN={secret}"));
    // The Agent runs now: no process's argv holds the secret.
    let ps = std::process::Command::new("ps").args(["-axww", "-o", "args="]).output().unwrap();
    assert!(ps.status.success());
    assert!(!String::from_utf8_lossy(&ps.stdout).contains(&secret), "a secret is visible in ps");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_changed_setting_marks_processes_stale_and_restart_skips_working_ones() {
    let dir = tempfile::tempdir().unwrap();
    let h = harness(&dir.path().join("data"), &dir.path().join("none.json"), vec![fake_with(&["--resume"])]);
    let idle = create(&h, dir.path(), "fake").await;
    assert_eq!(reply(&h, &idle, "env X").await, "env: X=<unset>");
    let p = processes(&h).await;
    assert_eq!((p.len(), p[0].stale, p[0].working), (1, false, false), "{p:?}");

    let busy = create(&h, dir.path(), "fake").await;
    let gate = dir.path().join("gate");
    h.execute(Command::Prompt {
        session_id: busy.clone(),
        thread_id: None,
        text: format!("gated {}", gate.display()),
        attachments: vec![],
        comment_ids: vec![],
    })
    .await
    .unwrap();
    for _ in 0..400 {
        if processes(&h).await.iter().any(|p| p.session_id == busy && p.working) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }

    set_env(&h, vec![var("X", "1", false)], &[]).await;
    let p = processes(&h).await;
    assert_eq!(p.len(), 2);
    assert!(p.iter().all(|p| p.stale), "{p:?}");
    assert!(p.iter().any(|p| p.session_id == busy && p.working));

    let r = h.execute(Command::RestartAgentProcesses { session_ids: vec![idle.clone(), busy.clone()] }).await.unwrap();
    let CommandResult::AgentsRestarted { restarted, skipped } = r else { panic!() };
    assert_eq!((restarted, skipped), (vec![idle.clone()], vec![busy.clone()]));
    let p = processes(&h).await;
    assert_eq!(p.iter().map(|p| p.session_id.as_str()).collect::<Vec<_>>(), [busy.as_str()], "the idle one stopped");
    // Its next prompt starts it with the new value.
    assert_eq!(reply(&h, &idle, "env X").await, "env: X=1");
    assert!(processes(&h).await.iter().any(|p| p.session_id == idle && !p.stale));
    std::fs::write(&gate, "").unwrap();
}

/// Runs only as a child of `a_user_set_base_url_passes_while_the_host_one_is_stripped`, which sets
/// the host var: tests cannot change their own env.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "run by a_user_set_base_url_passes_while_the_host_one_is_stripped"]
async fn base_url_child() {
    if std::env::var("ANTHROPIC_BASE_URL").ok().as_deref() != Some("http://host") {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let h = harness(&dir.path().join("data"), &dir.path().join("none.json"), vec![fake_with(&["--resume"])]);
    let sid = create(&h, dir.path(), "fake").await;
    assert_eq!(reply(&h, &sid, "env ANTHROPIC_BASE_URL").await, "env: ANTHROPIC_BASE_URL=<unset>", "the host value is stripped");
    set_env(&h, vec![var("ANTHROPIC_BASE_URL", "http://mine", false)], &[]).await;
    h.execute(Command::RestartAgentProcesses { session_ids: vec![sid.clone()] }).await.unwrap();
    assert_eq!(reply(&h, &sid, "env ANTHROPIC_BASE_URL").await, "env: ANTHROPIC_BASE_URL=http://mine", "the user's value passes");
    println!("base-url-child-ran");
}

#[test]
fn a_user_set_base_url_passes_while_the_host_one_is_stripped() {
    let out = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "base_url_child", "--ignored", "--nocapture"])
        .env("ANTHROPIC_BASE_URL", "http://host")
        .output()
        .unwrap();
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    assert!(out.status.success() && text.contains("base-url-child-ran"), "{text}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_terminal_sign_in_gets_the_user_env() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("credentials");
    let flag = format!("--auth-file={}", file.display());
    let h = harness(&dir.path().join("data"), &dir.path().join("none.json"), vec![fake_with(&["--auth", &flag, "--login-env=TOKEN,PLAIN"])]);
    set_env(&h, vec![var("TOKEN", "", true), var("PLAIN", "p", false)], &[("*/TOKEN", "s3cret")]).await;
    let sid = create(&h, dir.path(), "fake").await;
    assert!(turn_ends(&h, &sid, "hi").await.is_err());
    let (outcome, _, _) = sign_in_in_terminal(&h, &sid).await;
    assert_eq!(outcome, AuthOutcome::SignedIn);
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "TOKEN=s3cret PLAIN=p");
}
