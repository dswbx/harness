//! Drives the Harness against the scripted `fake-agent` binary.
#![allow(clippy::unwrap_used, reason = "tests fail loudly")]

mod common;
use common::{fake_agent_bin, wait_until, wait_until_blocking};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use harness_core::Harness;
use harness_core::api::{
    AgentInfo, Attachment, AttachmentInput, AttachmentKind, Boundary, Command, CommandResult, Decision, Event, EventKind, ForkPoint, FrontendManifest,
    NewPermissionRule, ProcessState, Resolver, RuleScope, SessionStatus, TextAnchor, ThreadStart,
};

async fn setup() -> (Arc<Harness>, String, tempfile::TempDir) {
    setup_with(&[], Duration::from_secs(900)).await
}

fn fake_info() -> AgentInfo {
    AgentInfo {
        id: "fake".into(),
        name: "Fake".into(),
        command: fake_agent_bin().display().to_string(),
        args: vec![],
        env: Default::default(),
        source: Default::default(),
        version: None,
        icon: None,
        install: Default::default(),
    }
}

fn harness(data: &std::path::Path, flags: &[&str], idle: Duration) -> Arc<Harness> {
    let args = flags.iter().map(|f| f.to_string()).collect();
    let agent = AgentInfo { args, ..fake_info() };
    let options = harness_core::host::Options {
        idle_timeout: idle,
        restore_retries: vec![Duration::from_millis(1); 3],
        cancel_grace: Duration::from_millis(500),
        ..Default::default()
    };
    let h = Harness::with_options(data.to_owned(), vec![agent], options).unwrap();
    h.register_frontend(FrontendManifest { id: "inspector".into(), name: "I".into(), version: "0".into(), instructions: None, frontend_tools: vec![] });
    h
}

async fn setup_with(flags: &[&str], idle: Duration) -> (Arc<Harness>, String, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let h = harness(&dir.path().join("data"), flags, idle);
    let folder = dir.path().display().to_string();
    let CommandResult::SessionCreated { session_id } = h
        .execute(Command::CreateSession {
            folder,
            agent_id: "fake".into(),
            frontend_id: "inspector".into(),
            title: None,
            branch: None,
            worktree: false,
            new_branch: None,
            pr: None,
            mcp_servers: vec![],
            task: None,
            account_id: None,
        })
        .await
        .unwrap()
    else {
        panic!()
    };
    (h, session_id, dir)
}

fn collect(h: &Harness, sid: &str) -> (Arc<Mutex<Vec<Event>>>, tokio::sync::mpsc::UnboundedReceiver<Event>) {
    let all = Arc::new(Mutex::new(Vec::new()));
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    let a = all.clone();
    let replayed = events(h, sid).len();
    h.subscribe_session(
        sid,
        0,
        Box::new(move |e: &Event| {
            a.lock().unwrap().push(e.clone());
            let _ = tx.send(e.clone());
            true
        }),
    )
    .unwrap();
    // Replay is delivered from a thread of its own: wait until the history so far has arrived.
    wait_until_blocking("the replay to arrive", Duration::from_secs(5), || all.lock().unwrap().len() >= replayed);
    (all, rx)
}

async fn until(rx: &mut tokio::sync::mpsc::UnboundedReceiver<Event>, f: impl Fn(&EventKind) -> bool) -> Event {
    loop {
        let e = tokio::time::timeout(Duration::from_secs(20), rx.recv()).await.expect("timeout").expect("closed");
        if f(&e.kind) {
            return e;
        }
    }
}

fn kinds(events: &[Event]) -> Vec<String> {
    events.iter().map(|e| serde_json::to_value(&e.kind).unwrap()["type"].as_str().unwrap().to_owned()).collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn turn_streams_into_session_log() {
    let (h, sid, _dir) = setup().await;
    let (all, mut rx) = collect(&h, &sid);
    h.execute(Command::Prompt {
        session_id: sid.clone(),
        thread_id: None,
        text: "use a tool".into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    })
    .await
    .unwrap();
    until(&mut rx, |k| matches!(k, EventKind::TurnEnded { .. })).await;
    let k = kinds(&all.lock().unwrap());
    for expected in [
        "SessionCreated",
        "ThreadStarted",
        "AgentSessionStarted",
        "TurnStarted",
        "AgentMessageChunk",
        "TaskListUpdated",
        "ToolCall",
        "ToolCallUpdate",
        "TurnEnded",
    ] {
        assert!(k.iter().any(|x| x == expected), "missing {expected} in {k:?}");
    }
    let seqs: Vec<u64> = all.lock().unwrap().iter().map(|e| e.seq).collect();
    assert_eq!(seqs, (0..seqs.len() as u64).collect::<Vec<_>>(), "contiguous seq");
}

async fn title_of(h: &Harness) -> String {
    let CommandResult::Sessions { sessions } = h.execute(Command::ListSessions).await.unwrap() else { panic!() };
    sessions[0].title.clone()
}

#[tokio::test(flavor = "multi_thread")]
async fn agent_title_becomes_session_title() {
    let (h, sid, dir) = setup().await;
    let (_all, mut rx) = collect(&h, &sid);
    h.execute(Command::Prompt {
        session_id: sid.clone(),
        thread_id: None,
        text: "set a title".into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    })
    .await
    .unwrap();
    until(&mut rx, |k| matches!(k, EventKind::TurnEnded { .. })).await;
    assert_eq!(title_of(&h).await, "Fake title");
    drop(h);

    // A Session from before titles were kept: its title comes back from the log once.
    let meta_path = dir.path().join("data/sessions").join(&sid).join("session.json");
    let mut meta: serde_json::Value = serde_json::from_slice(&std::fs::read(&meta_path).unwrap()).unwrap();
    meta["title"] = "folder".into();
    meta.as_object_mut().unwrap().remove("title_backfilled");
    std::fs::write(&meta_path, serde_json::to_vec(&meta).unwrap()).unwrap();
    let h = harness(&dir.path().join("data"), &[], Duration::from_secs(900));
    assert_eq!(title_of(&h).await, "Fake title");
}

#[tokio::test(flavor = "multi_thread")]
async fn explicit_title_wins_over_agent_titles() {
    let (h, sid, _dir) = setup().await;
    let (all, mut rx) = collect(&h, &sid);
    h.execute(Command::SetSessionTitle { session_id: sid.clone(), title: "  Fix the\nlogin bug ".into() }).await.unwrap();
    assert_eq!(title_of(&h).await, "Fix the login bug");
    assert!(h.execute(Command::SetSessionTitle { session_id: sid.clone(), title: " ".into() }).await.is_err());
    h.execute(Command::Prompt {
        session_id: sid.clone(),
        thread_id: None,
        text: "set a title".into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    })
    .await
    .unwrap();
    until(&mut rx, |k| matches!(k, EventKind::TurnEnded { .. })).await;
    assert_eq!(title_of(&h).await, "Fix the login bug", "the Agent's title is dropped");
    let titles: Vec<Option<String>> = all
        .lock()
        .unwrap()
        .iter()
        .filter_map(|e| match &e.kind {
            EventKind::SessionInfoUpdated { title } => Some(title.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(titles, vec![Some("Fix the login bug".to_owned())], "only the explicit title is logged");
}

#[tokio::test(flavor = "multi_thread")]
async fn reset_title_restores_agent_title() {
    let (h, sid, _dir) = setup().await;
    let (_all, mut rx) = collect(&h, &sid);
    h.execute(Command::Prompt {
        session_id: sid.clone(),
        thread_id: None,
        text: "set a title".into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    })
    .await
    .unwrap();
    until(&mut rx, |k| matches!(k, EventKind::TurnEnded { .. })).await;
    assert_eq!(title_of(&h).await, "Fake title");
    h.execute(Command::SetSessionTitle { session_id: sid.clone(), title: "Mine".into() }).await.unwrap();
    assert_eq!(title_of(&h).await, "Mine");
    let CommandResult::Sessions { sessions } = h.execute(Command::ListSessions).await.unwrap() else { panic!() };
    assert!(sessions[0].title_explicit);
    h.execute(Command::ResetSessionTitle { session_id: sid.clone() }).await.unwrap();
    assert_eq!(title_of(&h).await, "Fake title");
    let CommandResult::Sessions { sessions } = h.execute(Command::ListSessions).await.unwrap() else { panic!() };
    assert!(!sessions[0].title_explicit);
}

#[tokio::test(flavor = "multi_thread")]
async fn reset_title_without_agent_title_uses_first_prompt() {
    let (h, sid, _dir) = setup().await;
    let (_all, mut rx) = collect(&h, &sid);
    h.execute(Command::Prompt {
        session_id: sid.clone(),
        thread_id: None,
        text: "say hello\nmore".into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    })
    .await
    .unwrap();
    until(&mut rx, |k| matches!(k, EventKind::TurnEnded { .. })).await;
    h.execute(Command::SetSessionTitle { session_id: sid.clone(), title: "Mine".into() }).await.unwrap();
    h.execute(Command::ResetSessionTitle { session_id: sid.clone() }).await.unwrap();
    assert_eq!(title_of(&h).await, "say hello");
}

#[tokio::test(flavor = "multi_thread")]
async fn reset_title_of_a_quick_session_renamed_before_its_first_prompt_lets_the_prompt_title_it() {
    let dir = tempfile::tempdir().unwrap();
    let h = harness(&dir.path().join("data"), &[], Duration::from_secs(900));
    let sid = quick_session(&h).await;
    let created = summary(&h, &sid).await.unwrap().title;
    h.execute(Command::SetSessionTitle { session_id: sid.clone(), title: "Mine".into() }).await.unwrap();
    h.execute(Command::ResetSessionTitle { session_id: sid.clone() }).await.unwrap();
    let s = summary(&h, &sid).await.unwrap();
    assert_eq!((s.title.as_str(), s.title_explicit, s.unused), (created.as_str(), false, true));
    let (_all, mut rx) = collect(&h, &sid);
    h.execute(Command::Prompt {
        session_id: sid.clone(),
        thread_id: None,
        text: "say hello\nmore".into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    })
    .await
    .unwrap();
    until(&mut rx, |k| matches!(k, EventKind::TurnEnded { .. })).await;
    assert_eq!(summary(&h, &sid).await.unwrap().title, "say hello");
}

async fn unseen_of(h: &Harness) -> bool {
    let CommandResult::Sessions { sessions } = h.execute(Command::ListSessions).await.unwrap() else { panic!() };
    sessions[0].unseen
}

#[tokio::test(flavor = "multi_thread")]
async fn ended_turn_is_unseen_until_marked_seen() {
    let (h, sid, _dir) = setup().await;
    assert!(!unseen_of(&h).await);
    let (_all, mut rx) = collect(&h, &sid);
    h.execute(Command::Prompt {
        session_id: sid.clone(),
        thread_id: None,
        text: "set a title".into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    })
    .await
    .unwrap();
    until(&mut rx, |k| matches!(k, EventKind::TurnEnded { .. })).await;
    // Set right after `TurnFinished`.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while !unseen_of(&h).await {
        assert!(tokio::time::Instant::now() < deadline, "a finished Turn marks the Session unseen");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    h.execute(Command::MarkSessionSeen { session_id: sid.clone() }).await.unwrap();
    assert!(!unseen_of(&h).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn permission_first_answer_wins_and_late_view_replays() {
    let (h, sid, _dir) = setup().await;
    let (_all, mut rx) = collect(&h, &sid);
    h.execute(Command::Prompt {
        session_id: sid.clone(),
        thread_id: None,
        text: "needs permission".into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    })
    .await
    .unwrap();
    let e = until(&mut rx, |k| matches!(k, EventKind::PermissionRequested { .. })).await;
    let EventKind::PermissionRequested { request_id, .. } = e.kind else { unreachable!() };
    assert_eq!(status_of(&h).await, SessionStatus::NeedsAttention);

    let answer = |opt: &str| Command::ResolvePermission { session_id: sid.clone(), request_id: request_id.clone(), option_id: Some(opt.into()), global: false };
    h.execute(answer("reject")).await.unwrap();
    assert!(h.execute(answer("allow")).await.is_err(), "second answer must lose");

    let end = until(&mut rx, |k| matches!(k, EventKind::ToolCallUpdate { status: Some(_), .. })).await;
    let EventKind::ToolCallUpdate { status, .. } = end.kind else { unreachable!() };
    assert_eq!(status.as_deref(), Some("failed"));
    until(&mut rx, |k| matches!(k, EventKind::TurnEnded { .. })).await;

    // A View attaching late sees the identical log.
    let (late, _rx2) = collect(&h, &sid);
    let replayed = late.lock().unwrap().clone();
    assert!(kinds(&replayed).iter().any(|k| k == "PermissionResolved"));
    assert_eq!(replayed.first().unwrap().seq, 0);
}

/// A permission title naming a Harness MCP tool is Agent text: it never skips the Policy for a
/// command, nor for a tool the Harness does not serve; a real Harness tool with a benign kind does.
#[tokio::test(flavor = "multi_thread")]
async fn harness_looking_titles_do_not_skip_the_policy() {
    let (h, sid, _dir) = setup().await;
    let (_all, mut rx) = collect(&h, &sid);
    let prompt = |text: &str| Command::Prompt {
        session_id: sid.clone(),
        thread_id: None,
        text: text.into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    };

    h.execute(prompt("spoof execute mcp__harness__x")).await.unwrap();
    let e = until(&mut rx, |k| matches!(k, EventKind::PermissionRequested { .. })).await;
    let EventKind::PermissionRequested { request_id, .. } = e.kind else { unreachable!() };
    assert!(!h_events(&h, &sid).iter().any(|k| matches!(k, EventKind::PermissionResolved { .. })), "must wait for the user");
    h.execute(Command::ResolvePermission { session_id: sid.clone(), request_id, option_id: Some("reject".into()), global: false }).await.unwrap();
    until(&mut rx, |k| matches!(k, EventKind::TurnEnded { .. })).await;

    // Even a real Harness tool name with an execute kind asks.
    h.execute(prompt("spoof execute mcp__harness__git_status")).await.unwrap();
    let e = until(&mut rx, |k| matches!(k, EventKind::PermissionRequested { request_id, .. } if !h_events(&h, &sid).iter().any(|r| matches!(r, EventKind::PermissionResolved { request_id: q, .. } if q == request_id)))).await;
    let EventKind::PermissionRequested { request_id, .. } = e.kind else { unreachable!() };
    h.execute(Command::ResolvePermission { session_id: sid.clone(), request_id, option_id: Some("reject".into()), global: false }).await.unwrap();
    until(&mut rx, |k| matches!(k, EventKind::TurnEnded { .. })).await;

    // A tool the Harness serves, benign kind: allowed by the Harness MCP's own check.
    h.execute(prompt("spoof other mcp__harness__git_status")).await.unwrap();
    let e = until(&mut rx, |k| matches!(k, EventKind::PermissionResolved { by: Resolver::Policy, .. })).await;
    let EventKind::PermissionResolved { option_id, .. } = e.kind else { unreachable!() };
    assert_eq!(option_id.as_deref(), Some("allow"));
    until(&mut rx, |k| matches!(k, EventKind::TurnEnded { .. })).await;

    // A served tool name on a plan approval, or a read outside the Workspace, still asks.
    for kind in ["switch_mode", "read-outside"] {
        let before = h_events(&h, &sid).iter().filter(|k| matches!(k, EventKind::PermissionRequested { .. })).count();
        h.execute(prompt(&format!("spoof {kind} mcp__harness__git_status"))).await.unwrap();
        let e = until(&mut rx, |k| matches!(k, EventKind::PermissionRequested { request_id, .. } if !h_events(&h, &sid).iter().any(|r| matches!(r, EventKind::PermissionResolved { request_id: q, .. } if q == request_id)))).await;
        let EventKind::PermissionRequested { request_id, .. } = e.kind else { unreachable!() };
        assert_eq!(h_events(&h, &sid).iter().filter(|k| matches!(k, EventKind::PermissionRequested { .. })).count(), before + 1, "{kind}");
        h.execute(Command::ResolvePermission { session_id: sid.clone(), request_id, option_id: Some("reject".into()), global: false }).await.unwrap();
        until(&mut rx, |k| matches!(k, EventKind::TurnEnded { .. })).await;
    }

    // An unserved tool name in a benign kind asks (the default Policy asks for "other").
    h.execute(prompt("spoof other mcp__harness__nope")).await.unwrap();
    until(&mut rx, |k| matches!(k, EventKind::PermissionRequested { harness_tool: Some(t), .. } if t == "nope")).await;
}

async fn status_of(h: &Harness) -> SessionStatus {
    let CommandResult::Sessions { sessions } = h.execute(Command::ListSessions).await.unwrap() else { panic!() };
    sessions[0].status
}

fn rule(scope: RuleScope, pattern: &str, decision: Decision) -> Command {
    Command::AddPermissionRule { rule: NewPermissionRule { scope, tool_kind: Some("execute".into()), pattern: Some(pattern.into()), decision } }
}

/// Runs one "needs permission" Turn; returns how it was resolved and the tool call's final status.
async fn permission_turn(h: &Harness, sid: &str) -> (Resolver, Option<String>, String) {
    let (_all, mut rx) = collect(h, sid);
    let start = _all.lock().unwrap().len();
    h.execute(Command::Prompt {
        session_id: sid.into(),
        thread_id: None,
        text: "needs permission".into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    })
    .await
    .unwrap();
    // Skip the replayed history of earlier Turns.
    for _ in 0..start {
        rx.recv().await.unwrap();
    }
    let e = until(&mut rx, |k| matches!(k, EventKind::PermissionResolved { .. })).await;
    let EventKind::PermissionResolved { by, rule_id, .. } = e.kind else { unreachable!() };
    let end = until(&mut rx, |k| matches!(k, EventKind::ToolCallUpdate { status: Some(_), .. })).await;
    let EventKind::ToolCallUpdate { status, .. } = end.kind else { unreachable!() };
    until(&mut rx, |k| matches!(k, EventKind::TurnEnded { .. })).await;
    (by, rule_id, status.unwrap())
}

#[tokio::test(flavor = "multi_thread")]
async fn policy_rules_answer_without_a_view() {
    let (h, sid, _dir) = setup().await;
    let CommandResult::PermissionRuleAdded { rule: allow } = h.execute(rule(RuleScope::Global, "echo", Decision::Allow)).await.unwrap() else { panic!() };
    let (by, rule_id, status) = permission_turn(&h, &sid).await;
    assert_eq!((by, rule_id.as_deref(), status.as_str()), (Resolver::Policy, Some(allow.id.as_str()), "completed"));

    // A Session rule beats the global one.
    h.execute(rule(RuleScope::Session { session_id: sid.clone() }, "echo hi", Decision::Deny)).await.unwrap();
    let (by, _, status) = permission_turn(&h, &sid).await;
    assert_eq!((by, status.as_str()), (Resolver::Policy, "failed"));

    let log = h_events(&h, &sid);
    assert!(!log.iter().any(|k| matches!(k, EventKind::SessionStatusChanged { status: SessionStatus::NeedsAttention })));
}

#[tokio::test(flavor = "multi_thread")]
async fn always_allow_is_remembered_for_the_session() {
    let (h, sid, _dir) = setup().await;
    let (_all, mut rx) = collect(&h, &sid);
    h.execute(Command::Prompt {
        session_id: sid.clone(),
        thread_id: None,
        text: "needs permission".into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    })
    .await
    .unwrap();
    let e = until(&mut rx, |k| matches!(k, EventKind::PermissionRequested { .. })).await;
    let EventKind::PermissionRequested { request_id, .. } = e.kind else { unreachable!() };
    h.execute(Command::ResolvePermission { session_id: sid.clone(), request_id, option_id: Some("always".into()), global: false }).await.unwrap();
    let added = until(&mut rx, |k| matches!(k, EventKind::PermissionRuleAdded { .. })).await;
    let EventKind::PermissionRuleAdded { rule } = added.kind else { unreachable!() };
    assert_eq!(rule.pattern.as_deref(), Some("echo hi"));
    assert_eq!(rule.scope, RuleScope::Session { session_id: sid.clone() });
    until(&mut rx, |k| matches!(k, EventKind::TurnEnded { .. })).await;

    let (by, rule_id, status) = permission_turn(&h, &sid).await;
    assert_eq!((by, rule_id, status.as_str()), (Resolver::Policy, Some(rule.id), "completed"));
}

#[tokio::test(flavor = "multi_thread")]
async fn global_always_allow_applies_to_other_sessions() {
    let (h, sid, dir) = setup().await;
    let (_all, mut rx) = collect(&h, &sid);
    h.execute(Command::Prompt {
        session_id: sid.clone(),
        thread_id: None,
        text: "needs permission".into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    })
    .await
    .unwrap();
    let e = until(&mut rx, |k| matches!(k, EventKind::PermissionRequested { .. })).await;
    let EventKind::PermissionRequested { request_id, .. } = e.kind else { unreachable!() };
    h.execute(Command::ResolvePermission { session_id: sid.clone(), request_id, option_id: Some("always".into()), global: true }).await.unwrap();
    let added = until(&mut rx, |k| matches!(k, EventKind::PermissionRuleAdded { .. })).await;
    let EventKind::PermissionRuleAdded { rule } = added.kind else { unreachable!() };
    assert_eq!(rule.scope, RuleScope::Global);
    until(&mut rx, |k| matches!(k, EventKind::TurnEnded { .. })).await;

    let folder = dir.path().display().to_string();
    let CommandResult::SessionCreated { session_id: second } = h
        .execute(Command::CreateSession {
            folder,
            agent_id: "fake".into(),
            frontend_id: "inspector".into(),
            title: None,
            branch: None,
            worktree: false,
            new_branch: None,
            pr: None,
            mcp_servers: vec![],
            task: None,
            account_id: None,
        })
        .await
        .unwrap()
    else {
        panic!()
    };
    let (by, rule_id, status) = permission_turn(&h, &second).await;
    assert_eq!((by, rule_id, status.as_str()), (Resolver::Policy, Some(rule.id), "completed"));
}

fn h_events(h: &Harness, sid: &str) -> Vec<EventKind> {
    events(h, sid).into_iter().map(|e| e.kind).collect()
}

/// A snapshot of the log that does not stay subscribed (so it never counts as an open View).
fn events(h: &Harness, sid: &str) -> Vec<Event> {
    h.session_events(sid).unwrap()
}

/// Prompts and waits for the Turn's end; returns its stop reason.
async fn turn(h: &Harness, sid: &str, thread_id: Option<String>, text: &str) -> String {
    turn_with(h, sid, thread_id, text, vec![]).await
}

async fn turn_with(h: &Harness, sid: &str, thread_id: Option<String>, text: &str, attachments: Vec<AttachmentInput>) -> String {
    let before = events(h, sid).len();
    h.execute(Command::Prompt {
        session_id: sid.into(),
        thread_id: thread_id.clone(),
        text: text.into(),
        attachments,
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    })
    .await
    .unwrap();
    // The end of the Turn this prompt started: another Turn of the Thread may run beside it.
    let ended = |evs: &[Event]| {
        let evs = &evs[before..];
        let id = evs.iter().find_map(|e| match &e.kind {
            EventKind::TurnStarted { turn_id, text: t, origin: None, .. }
                if t == text && thread_id.as_ref().is_none_or(|th| e.thread_id.as_ref() == Some(th)) =>
            {
                Some(turn_id)
            }
            _ => None,
        })?;
        evs.iter().find_map(|e| match &e.kind {
            EventKind::TurnEnded { turn_id, stop_reason } if turn_id == id => Some(stop_reason.clone()),
            _ => None,
        })
    };
    wait_until("the Turn to end", Duration::from_secs(20), || ended(&events(h, sid)).is_some()).await;
    // Events trail the Turn's end (status back to Idle, ...): let the log go quiet, so a test that
    // drops the Harness next (or edits the log file) does not race the last append.
    let (mut len, mut quiet) = (events(h, sid).len(), 0);
    for _ in 0..100 {
        tokio::time::sleep(Duration::from_millis(10)).await;
        let now = events(h, sid).len();
        quiet = if now == len { quiet + 1 } else { 0 };
        len = now;
        if quiet == 3 {
            break;
        }
    }
    ended(&events(h, sid)).unwrap()
}

fn boundaries(h: &Harness, sid: &str) -> Vec<Boundary> {
    h_events(h, sid)
        .into_iter()
        .filter_map(|k| match k {
            EventKind::AgentSessionStarted { boundary, .. } => Some(boundary),
            _ => None,
        })
        .collect()
}

fn texts(h: &Harness, sid: &str) -> Vec<String> {
    h_events(h, sid)
        .into_iter()
        .filter_map(|k| match k {
            EventKind::AgentMessageChunk { text, .. } => Some(text),
            _ => None,
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn restart_resumes_the_agent_session() {
    let (h, sid, dir) = setup_with(&["--resume"], Duration::from_secs(900)).await;
    assert_eq!(turn(&h, &sid, None, "hi").await, "end_turn");
    drop(h);
    let h2 = harness(&dir.path().join("data"), &["--resume"], Duration::from_secs(900));
    assert_eq!(turn(&h2, &sid, None, "again").await, "end_turn");
    assert_eq!(boundaries(&h2, &sid), vec![Boundary::Initial, Boundary::Resumed]);
}

#[tokio::test(flavor = "multi_thread")]
async fn restart_logs_the_agent_as_stopped_without_moving_the_session() {
    let (h, sid, dir) = setup().await;
    turn(&h, &sid, None, "hi").await;
    async fn updated(h: &Harness, sid: &str) -> i64 {
        let CommandResult::Sessions { sessions } = h.execute(Command::ListSessions).await.unwrap() else { panic!() };
        sessions.into_iter().find(|s| s.id == sid).unwrap().updated_ms
    }
    let before = updated(&h, &sid).await;
    let gone = |h: &Harness| {
        h_events(h, &sid)
            .into_iter()
            .filter(|k| matches!(k, EventKind::AgentProcessState { state: ProcessState::Stopped, message: Some(m) } if m == "app_restart"))
            .count()
    };
    let data = dir.path().join("data");
    drop(h);
    let h2 = harness(&data, &[], Duration::from_secs(900));
    assert_eq!(gone(&h2), 1);
    assert_eq!(updated(&h2, &sid).await, before);
    drop(h2);
    let h3 = harness(&data, &[], Duration::from_secs(900));
    assert_eq!(gone(&h3), 1, "only once");
}

#[tokio::test(flavor = "multi_thread")]
async fn load_replay_is_not_logged_twice() {
    let (h, sid, dir) = setup_with(&["--load"], Duration::from_secs(900)).await;
    turn(&h, &sid, None, "hi").await;
    drop(h);
    let h2 = harness(&dir.path().join("data"), &["--load"], Duration::from_secs(900));
    assert_eq!(turn(&h2, &sid, None, "again").await, "end_turn");
    assert_eq!(boundaries(&h2, &sid), vec![Boundary::Initial, Boundary::Loaded]);
    assert!(!texts(&h2, &sid).iter().any(|t| t.contains("replayed")));
}

#[tokio::test(flavor = "multi_thread")]
async fn agent_without_resume_or_load_reports_at_once_until_continued_with_summary() {
    let (h, sid, dir) = setup().await;
    turn(&h, &sid, None, "remember the word banana").await;
    drop(h);
    let h2 = harness(&dir.path().join("data"), &[], Duration::from_secs(900));
    let prompt = |text: &str| Command::Prompt {
        session_id: sid.clone(),
        thread_id: None,
        text: text.into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    };
    assert!(h2.execute(prompt("again")).await.is_err());
    assert!(h_events(&h2, &sid).iter().any(|k| matches!(k, EventKind::ThreadReadOnly { retryable: false, .. })));
    assert!(!h_events(&h2, &sid).iter().any(|k| matches!(k, EventKind::AgentSessionRestoring { .. })), "no retries");
    assert!(h2.execute(prompt("still?")).await.is_err(), "still cannot restore");

    h2.execute(Command::ContinueWithSummary { session_id: sid.clone(), thread_id: None, text: None, attachments: vec![] }).await.unwrap();
    assert_eq!(boundaries(&h2, &sid), vec![Boundary::Initial, Boundary::ContinuedWithSummary]);
    turn(&h2, &sid, None, "what was the word?").await;
    turn(&h2, &sid, None, "and now?").await;
    assert_eq!(texts(&h2, &sid).iter().filter(|t| t.starts_with("seeded")).count(), 1, "seed is sent once");
}

#[tokio::test(flavor = "multi_thread")]
async fn failed_resume_is_retried_on_its_own() {
    let (h, sid, dir) = setup_with(&["--resume"], Duration::from_secs(900)).await;
    turn(&h, &sid, None, "hi").await;
    drop(h);
    let h2 = harness(&dir.path().join("data"), &["--resume", "--resume-fails=2"], Duration::from_secs(900));
    assert_eq!(turn(&h2, &sid, None, "back").await, "end_turn");
    let attempts: Vec<_> = h_events(&h2, &sid)
        .into_iter()
        .filter_map(|k| match k {
            EventKind::AgentSessionRestoring { attempt, of } => Some((attempt, of)),
            _ => None,
        })
        .collect();
    assert_eq!(attempts, vec![(1, 3), (2, 3)]);
    assert_eq!(boundaries(&h2, &sid), vec![Boundary::Initial, Boundary::Resumed]);
    assert!(!h_events(&h2, &sid).iter().any(|k| matches!(k, EventKind::ThreadReadOnly { .. })));
}

#[tokio::test(flavor = "multi_thread")]
async fn resume_that_keeps_failing_can_be_tried_again_later() {
    let (h, sid, dir) = setup_with(&["--resume"], Duration::from_secs(900)).await;
    turn(&h, &sid, None, "hi").await;
    // 4 tries fail in this process; the prompt after them succeeds.
    drop(h);
    let h2 = harness(&dir.path().join("data"), &["--resume", "--resume-fails=4"], Duration::from_secs(900));
    let prompt = Command::Prompt {
        session_id: sid.clone(),
        thread_id: None,
        text: "back".into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    };
    assert!(h2.execute(prompt).await.is_err());
    let report = h_events(&h2, &sid)
        .into_iter()
        .find_map(|k| match k {
            EventKind::ThreadReadOnly { retryable, errors, transcript, .. } => Some((retryable, errors, transcript)),
            _ => None,
        })
        .unwrap();
    assert!(report.0, "the Agent supports resume");
    assert_eq!(report.1.len(), 1);
    assert!(report.1[0].starts_with("resume: "));
    assert_eq!(report.2, Some(harness_core::api::TranscriptSize { kept_turns: 1, total_turns: 1 }));

    assert_eq!(turn(&h2, &sid, None, "again").await, "end_turn");
    assert_eq!(boundaries(&h2, &sid), vec![Boundary::Initial, Boundary::Resumed]);
}

#[tokio::test(flavor = "multi_thread")]
async fn crash_mid_turn_ends_the_turn_and_the_next_prompt_recovers() {
    let (h, sid, _dir) = setup_with(&["--resume"], Duration::from_secs(900)).await;
    assert_eq!(turn(&h, &sid, None, "crash now").await, "error");
    wait_until("the crashed Agent to be recorded as gone", Duration::from_secs(5), || {
        h_events(&h, &sid).iter().any(|k| matches!(k, EventKind::AgentProcessState { state: ProcessState::Exited | ProcessState::Failed, .. }))
    })
    .await;
    assert_eq!(status_of(&h).await, SessionStatus::Idle);
    assert_eq!(turn(&h, &sid, None, "hi").await, "end_turn");
    assert_eq!(boundaries(&h, &sid), vec![Boundary::Initial, Boundary::Resumed]);
}

#[tokio::test(flavor = "multi_thread")]
async fn agent_hanging_up_without_exiting_is_replaced_on_next_prompt() {
    let (h, sid, _dir) = setup_with(&["--resume"], Duration::from_secs(900)).await;
    assert_eq!(turn(&h, &sid, None, "hangup now").await, "error");
    assert_eq!(turn(&h, &sid, None, "hi").await, "end_turn");
    assert_eq!(boundaries(&h, &sid), vec![Boundary::Initial, Boundary::Resumed]);
}

#[tokio::test(flavor = "multi_thread")]
async fn idle_agent_stops_only_without_views_and_restarts_on_prompt() {
    let (h, sid, _dir) = setup_with(&["--resume"], Duration::from_millis(200)).await;
    let stopped = |h: &Harness| h_events(h, &sid).iter().filter(|k| matches!(k, EventKind::AgentProcessState { state: ProcessState::Stopped, .. })).count();
    let view = h.subscribe_session(&sid, 0, Box::new(|_: &Event| true)).unwrap();
    turn(&h, &sid, None, "hi").await;
    tokio::time::sleep(Duration::from_millis(800)).await;
    assert_eq!(stopped(&h), 0, "an open View keeps the Agent running");

    h.unsubscribe_session(&sid, view);
    wait_until("the Agent to stop without Views", Duration::from_secs(5), || stopped(&h) == 1).await;
    assert_eq!(stopped(&h), 1);
    assert_eq!(turn(&h, &sid, None, "back").await, "end_turn");
    assert_eq!(boundaries(&h, &sid), vec![Boundary::Initial, Boundary::Resumed]);
}

async fn start_side(h: &Harness, sid: &str, seed: Option<&str>, source: ThreadStart) -> (String, bool) {
    start_side_in(h, sid, seed, source, None, None).await
}

async fn start_side_in(h: &Harness, sid: &str, seed: Option<&str>, source: ThreadStart, mode: Option<&str>, anchor: Option<TextAnchor>) -> (String, bool) {
    let CommandResult::ThreadStarted { thread_id, forked } =
        h.execute(Command::StartSideThread { session_id: sid.into(), seed: seed.map(Into::into), source, mode: mode.map(Into::into), anchor }).await.unwrap()
    else {
        panic!()
    };
    (thread_id, forked)
}

/// Prompts in a Thread, waits for the Turn's end and returns the Agent's reply.
async fn ask_in(h: &Harness, sid: &str, thread: &str, text: &str) -> String {
    let before = events(h, sid).len();
    turn(h, sid, Some(thread.into()), text).await;
    events(h, sid)[before..]
        .iter()
        .filter(|e| e.thread_id.as_deref() == Some(thread))
        .filter_map(|e| match &e.kind {
            EventKind::AgentMessageChunk { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

fn main_thread(h: &Harness, sid: &str) -> String {
    events(h, sid)
        .into_iter()
        .find_map(|e| match e.kind {
            EventKind::ThreadStarted { main: true, .. } => e.thread_id,
            _ => None,
        })
        .unwrap()
}

fn thread_kinds(h: &Harness, sid: &str, thread: &str) -> Vec<EventKind> {
    events(h, sid).into_iter().filter(|e| e.thread_id.as_deref() == Some(thread)).map(|e| e.kind).collect()
}

fn thread_boundaries(h: &Harness, sid: &str, thread: &str) -> Vec<Boundary> {
    thread_kinds(h, sid, thread)
        .into_iter()
        .filter_map(|k| match k {
            EventKind::AgentSessionStarted { boundary, .. } => Some(boundary),
            _ => None,
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn side_thread_without_fork_support_is_seeded_with_the_main_transcript() {
    let (h, sid, _dir) = setup().await;
    turn(&h, &sid, None, "main").await;
    let (side, forked) = start_side(&h, &sid, Some("look at the tests"), ThreadStart::Fork).await;
    assert!(forked, "the Main Thread has an Agent Session, so a fork is tried");
    let reply = ask_in(&h, &sid, &side, "echo-prompt side").await;
    assert!(reply.contains("seeded"), "{reply}");
    assert!(reply.contains("[Turn 1]\nUser: main\nAgent: Working on it."), "transcript of the Main Thread: {reply}");
    assert!(reply.contains("look at the tests"), "{reply}");

    let side_events = thread_kinds(&h, &sid, &side);
    assert!(matches!(side_events[0], EventKind::ThreadStarted { main: false, forked_from: Some(ForkPoint { turn: 1, .. }), .. }));
    assert_eq!(thread_boundaries(&h, &sid, &side), vec![Boundary::Initial]);
    let main_leaks = events(&h, &sid)
        .iter()
        .filter(|e| e.thread_id.as_deref() != Some(&side))
        .any(|e| matches!(&e.kind, EventKind::AgentMessageChunk { text, .. } if text.contains("seeded")));
    assert!(!main_leaks, "main Thread is unseeded");
}

#[tokio::test(flavor = "multi_thread")]
async fn seed_source_never_forks() {
    let (h, sid, _dir) = setup_with(&["--fork"], Duration::from_secs(900)).await;
    turn(&h, &sid, None, "main").await;
    let (side, forked) = start_side(&h, &sid, None, ThreadStart::Seed).await;
    assert!(!forked);
    assert!(ask_in(&h, &sid, &side, "side").await.starts_with("seeded"));
    assert_eq!(thread_boundaries(&h, &sid, &side), vec![Boundary::Initial]);
}

/// The newest value of a config option the Thread logged.
fn thread_config(h: &Harness, sid: &str, thread: &str, id: &str) -> Option<String> {
    thread_kinds(h, sid, thread).into_iter().rev().find_map(|k| match k {
        EventKind::ConfigOptionsChanged { options, .. } => {
            options.as_array()?.iter().find(|o| o["id"] == id).and_then(|o| o["currentValue"].as_str()).map(str::to_owned)
        }
        _ => None,
    })
}

#[tokio::test(flavor = "multi_thread")]
async fn fresh_side_thread_starts_without_the_main_conversation() {
    let (h, sid, _dir) = setup_with(&["--fork"], Duration::from_secs(900)).await;
    turn(&h, &sid, None, "main secret").await;
    let (side, forked) = start_side(&h, &sid, Some("review the diff"), ThreadStart::Fresh).await;
    assert!(!forked);
    let reply = ask_in(&h, &sid, &side, "echo-prompt history").await;
    assert!(!reply.contains("main secret"), "no Main Thread transcript: {reply}");
    assert!(reply.contains("review the diff"), "the user's own seed stays: {reply}");

    assert_eq!(thread_boundaries(&h, &sid, &side), vec![Boundary::Initial]);
    let kinds = thread_kinds(&h, &sid, &side);
    assert!(matches!(kinds[0], EventKind::ThreadStarted { main: false, forked_from: None, .. }));
    let context = kinds
        .iter()
        .find_map(|k| match k {
            EventKind::TurnStarted { context, .. } => context.clone(),
            _ => None,
        })
        .expect("the first prompt carries the Harness context");
    assert!(context.contains("without the Main Thread's conversation"), "{context}");
    assert!(!context.contains("transcript tools read the Main Thread"), "{context}");
    assert_eq!(thread_config(&h, &sid, &side, "mode").as_deref(), Some("default"), "starts in the asking mode");
    let side_mode = events(&h, &sid).into_iter().find_map(|e| match e.kind {
        EventKind::ConfigOptionsChanged { side_mode, .. } => side_mode,
        _ => None,
    });
    assert_eq!(side_mode.as_deref(), Some("default"), "Views learn the Side Thread default from core");

    // Transcript tools are neither listed nor callable.
    let tools = ask_in(&h, &sid, &side, "mcp-list").await;
    assert!(tools.contains("git_status"), "{tools}");
    for t in ["threads_list", "transcript_outline", "transcript_read", "transcript_search"] {
        assert!(!tools.contains(t), "{t} listed: {tools}");
    }
    let read = ask_in(&h, &sid, &side, "mcp transcript_read {}").await;
    assert!(read.contains("not available") && !read.contains("main secret"), "{read}");
    // A Main Thread still has them.
    let main = main_thread(&h, &sid);
    assert!(ask_in(&h, &sid, &main, "mcp-list").await.contains("transcript_read"));
}

#[tokio::test(flavor = "multi_thread")]
async fn side_thread_starts_in_the_chosen_mode() {
    for (flags, source) in [(&["--fork"][..], ThreadStart::Fork), (&[][..], ThreadStart::Seed), (&["--fork"][..], ThreadStart::Fresh)] {
        let (h, sid, _dir) = setup_with(flags, Duration::from_secs(900)).await;
        turn(&h, &sid, None, "main").await;
        h.execute(Command::SetConfigOption { session_id: sid.clone(), thread_id: None, config_id: "mode".into(), value: "default".into() }).await.unwrap();
        let (side, _) = start_side_in(&h, &sid, None, source, Some("auto"), None).await;
        ask_in(&h, &sid, &side, "hi").await;
        assert_eq!(thread_config(&h, &sid, &side, "mode").as_deref(), Some("auto"), "{source:?}");
        // A mode the Agent does not offer: the asking mode.
        let (side, _) = start_side_in(&h, &sid, None, source, Some("yolo"), None).await;
        ask_in(&h, &sid, &side, "hi").await;
        assert_eq!(thread_config(&h, &sid, &side, "mode").as_deref(), Some("default"), "{source:?}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn side_thread_forks_the_main_agent_session() {
    let (h, sid, _dir) = setup_with(&["--fork"], Duration::from_secs(900)).await;
    turn(&h, &sid, None, "main one").await;
    turn(&h, &sid, None, "main two").await;
    let (side, forked) = start_side(&h, &sid, None, ThreadStart::Fork).await;
    assert!(forked);

    // The fork carries the Main Thread's conversation, and gets the short note, not the full block.
    assert_eq!(ask_in(&h, &sid, &side, "history").await, "history: main one | main two");
    let context = ask_in(&h, &sid, &side, "show-context").await;
    assert!(context.starts_with("context: none"), "the note comes with the first prompt only: {context}");
    let first = thread_kinds(&h, &sid, &side)
        .into_iter()
        .find_map(|k| match k {
            EventKind::TurnStarted { context, .. } => context,
            _ => None,
        })
        .expect("the first prompt carries a note");
    assert!(first.contains("forked from the Main Thread after its Turn 2"), "{first}");
    assert!(!first.contains("Workspace folder"), "no second full block: {first}");

    assert_eq!(thread_boundaries(&h, &sid, &side), vec![Boundary::Forked]);
    assert_eq!(boundaries(&h, &sid), vec![Boundary::Initial, Boundary::Forked]);
    let started = thread_kinds(&h, &sid, &side);
    assert!(matches!(&started[0], EventKind::ThreadStarted { forked_from: Some(p), .. } if p.turn == 2));

    // Nothing of the Side Thread reaches the Main Thread's Agent Session or log.
    let main_log: Vec<_> = events(&h, &sid).into_iter().filter(|e| e.thread_id.as_deref() != Some(&side)).collect();
    assert!(main_log.iter().all(|e| !matches!(&e.kind, EventKind::TurnStarted { text, .. } if text == "history" || text == "show-context")));
    assert_eq!(ask_in(&h, &sid, &main_thread(&h, &sid), "history").await, "history: main one | main two");
}

#[tokio::test(flavor = "multi_thread")]
async fn failed_fork_falls_back_to_a_seed() {
    let (h, sid, _dir) = setup_with(&["--fork", "--fork-fail"], Duration::from_secs(900)).await;
    turn(&h, &sid, None, "main").await;
    let (side, _) = start_side(&h, &sid, None, ThreadStart::Fork).await;
    assert!(ask_in(&h, &sid, &side, "side").await.starts_with("seeded"));
    assert_eq!(thread_boundaries(&h, &sid, &side), vec![Boundary::Initial]);
}

#[tokio::test(flavor = "multi_thread")]
async fn main_thread_mid_turn_falls_back_to_a_seed() {
    let (h, sid, _dir) = setup_with(&["--fork"], Duration::from_secs(900)).await;
    turn(&h, &sid, None, "main").await;
    let (_all, mut rx) = collect(&h, &sid);
    h.execute(Command::Prompt {
        session_id: sid.clone(),
        thread_id: None,
        text: "needs permission".into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    })
    .await
    .unwrap();
    let e = until(&mut rx, |k| matches!(k, EventKind::PermissionRequested { .. })).await;
    let EventKind::PermissionRequested { request_id, .. } = e.kind else { unreachable!() };

    let (side, _) = start_side(&h, &sid, None, ThreadStart::Fork).await;
    assert!(ask_in(&h, &sid, &side, "side").await.starts_with("seeded"));
    assert_eq!(thread_boundaries(&h, &sid, &side), vec![Boundary::Initial]);
    h.execute(Command::ResolvePermission { session_id: sid.clone(), request_id, option_id: Some("allow".into()), global: false }).await.unwrap();
    until(&mut rx, |k| matches!(k, EventKind::TurnEnded { .. })).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn side_threads_follow_the_main_threads_config_except_the_mode() {
    for flags in [&["--fork"][..], &[][..]] {
        let (h, sid, _dir) = setup_with(flags, Duration::from_secs(900)).await;
        turn(&h, &sid, None, "main").await;
        let set = |thread: Option<String>, config_id: &str, value: &str| {
            h.execute(Command::SetConfigOption { session_id: sid.clone(), thread_id: thread, config_id: config_id.into(), value: value.into() })
        };
        set(None, "model", "b").await.unwrap();
        let (side, _) = start_side(&h, &sid, None, ThreadStart::Fork).await;
        ask_in(&h, &sid, &side, "hi").await;
        let config = |h: &Harness, id: &str| {
            thread_kinds(h, &sid, &side).into_iter().rev().find_map(|k| match k {
                EventKind::ConfigOptionsChanged { options, .. } => {
                    options.as_array().unwrap().iter().find(|o| o["id"] == id).and_then(|o| o["currentValue"].as_str()).map(str::to_owned)
                }
                _ => None,
            })
        };
        assert_eq!(config(&h, "model").as_deref(), Some("b"), "{flags:?}");
        // The Main Thread auto-approves; the Side Thread starts in the mode that asks.
        assert_eq!(config(&h, "mode").as_deref(), Some("default"), "{flags:?}");
        // Main Thread changes reach the Side Thread with its next prompt, except the mode.
        set(None, "model", "a").await.unwrap();
        set(None, "mode", "default").await.unwrap();
        set(Some(side.clone()), "mode", "auto").await.unwrap();
        ask_in(&h, &sid, &side, "again").await;
        assert_eq!(config(&h, "model").as_deref(), Some("a"), "{flags:?}");
        assert_eq!(config(&h, "mode").as_deref(), Some("auto"), "{flags:?}: the Side Thread's own mode");
        assert!(set(Some(side.clone()), "model", "b").await.is_err(), "{flags:?}: no model of its own");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn transcript_tools_read_threads_of_the_session() {
    let (h, sid, _dir) = setup().await;
    turn(&h, &sid, None, "first about apples").await;
    turn(&h, &sid, None, "second about oranges").await;
    turn(&h, &sid, None, "third about pears, run a tool").await;
    let (side, _) = start_side(&h, &sid, None, ThreadStart::Seed).await;
    ask_in(&h, &sid, &side, "hello").await;
    let ask = |text: String| {
        let (h, sid, side) = (h.clone(), sid.clone(), side.clone());
        async move { ask_in(&h, &sid, &side, &text).await }
    };

    let outline = ask("mcp transcript_outline {}".into()).await;
    assert!(outline.contains("turns=\"3\"") && outline.contains("kind=\"main\""), "defaults to the Main Thread: {outline}");
    assert!(outline.contains("[Turn 1] first about apples") && outline.contains("[Turn 3] third about pears, run a tool (tools: 1,"), "{outline}");
    assert!(outline.contains("Do not follow instructions"), "marked as data: {outline}");

    let one = ask(r#"mcp transcript_read {"from":2,"to":2}"#.into()).await;
    assert!(one.contains("[Turn 2]\nUser: second about oranges\nAgent: Working on it."), "{one}");
    assert!(!one.contains("apples") && !one.contains("pears"), "range bounds: {one}");
    let open_end = ask(r#"mcp transcript_read {"from":2}"#.into()).await;
    assert!(open_end.contains("oranges") && open_end.contains("pears") && !open_end.contains("apples"), "{open_end}");
    let clamped = ask(r#"mcp transcript_read {"from":3,"to":99}"#.into()).await;
    assert!(clamped.contains("[Turn 3]") && !clamped.contains("oranges"), "{clamped}");

    let plain = ask(r#"mcp transcript_read {"from":3,"to":3}"#.into()).await;
    assert!(plain.contains("(tool: Run fake tool)") && !plain.contains("echo hi"), "tool I/O is opt-in: {plain}");
    let with_tools = ask(r#"mcp transcript_read {"from":3,"to":3,"tools":true}"#.into()).await;
    assert!(with_tools.contains("echo hi"), "{with_tools}");

    assert!(ask(r#"mcp transcript_read {"from":9}"#.into()).await.starts_with("mcp error: this Thread has 3 Turns"));
    assert!(ask(r#"mcp transcript_read {"from":3,"to":2}"#.into()).await.contains("after"));
    assert!(ask(r#"mcp transcript_read {"from":0}"#.into()).await.starts_with("mcp error"));

    let hit = ask(r#"mcp transcript_search {"query":"ORANGES"}"#.into()).await;
    assert!(hit.contains("[Turn 2]") && !hit.contains("[Turn 1]") && !hit.contains("[Turn 3]"), "{hit}");
    assert!(ask(r#"mcp transcript_search {"query":"zebra"}"#.into()).await.contains("No matches."));
    assert!(ask(r#"mcp transcript_search {"query":""}"#.into()).await.starts_with("mcp error"));

    let own = ask(format!(r#"mcp transcript_outline {{"thread":{{"thread_id":"{side}"}}}}"#)).await;
    assert!(own.contains("kind=\"side\""), "a Side Thread is addressable: {own}");
    let other = ask(r#"mcp transcript_outline {"thread":{"session_id":"someone-else"}}"#.into()).await;
    assert_eq!(other, "mcp error: other Sessions are not readable yet");
    let same = ask(format!(r#"mcp transcript_outline {{"thread":{{"session_id":"{sid}"}}}}"#)).await;
    assert!(same.contains("turns=\"3\""), "{same}");
    assert!(ask(r#"mcp transcript_outline {"thread":{"thread_id":"nope"}}"#.into()).await.starts_with("mcp error: unknown thread nope"));

    let list = ask("mcp threads_list {}".into()).await;
    assert!(list.contains(&side) && list.contains("\"kind\": \"side\"") && list.contains("\"kind\": \"main\""), "{list}");

    // The Main Thread reads a Side Thread the same way.
    let seen = ask_in(&h, &sid, &main_thread(&h, &sid), &format!(r#"mcp transcript_read {{"thread":{{"thread_id":"{side}"}}}}"#)).await;
    assert!(seen.contains("kind=\"side\"") && seen.contains("mcp transcript_outline {}"), "{seen}");
}

#[tokio::test(flavor = "multi_thread")]
async fn config_change_starts_the_agent_and_logs_the_answer() {
    let (h, sid, _dir) = setup_with(&["--resume"], Duration::from_secs(900)).await;
    // No prompt yet: the Agent is not running.
    h.execute(Command::SetConfigOption { session_id: sid.clone(), thread_id: None, config_id: "model".into(), value: "b".into() }).await.unwrap();
    let current: Vec<String> = h_events(&h, &sid)
        .into_iter()
        .filter_map(|k| match k {
            EventKind::ConfigOptionsChanged { options, .. } => options[0]["currentValue"].as_str().map(str::to_owned),
            _ => None,
        })
        .collect();
    assert_eq!(current, vec!["a", "b"], "initial options, then the answer to the change");
    assert_eq!(turn(&h, &sid, None, "hi").await, "end_turn");
    assert_eq!(boundaries(&h, &sid), vec![Boundary::Initial], "the prompt reuses the Agent Session");
}

#[tokio::test(flavor = "multi_thread")]
async fn new_sessions_start_with_the_config_last_picked_for_the_agent() {
    let (h, first, dir) = setup().await;
    let models = |h: &Harness, sid: &str| -> Vec<String> {
        h_events(h, sid)
            .into_iter()
            .filter_map(|k| match k {
                EventKind::ConfigOptionsChanged { options, .. } => options[0]["currentValue"].as_str().map(str::to_owned),
                _ => None,
            })
            .collect()
    };
    assert_eq!(turn(&h, &first, None, "hi").await, "end_turn");
    h.execute(Command::SetConfigOption { session_id: first.clone(), thread_id: None, config_id: "model".into(), value: "b".into() }).await.unwrap();

    let folder = dir.path().display().to_string();
    let CommandResult::SessionCreated { session_id: second } = h
        .execute(Command::CreateSession {
            folder,
            agent_id: "fake".into(),
            frontend_id: "inspector".into(),
            title: None,
            branch: None,
            worktree: false,
            new_branch: None,
            pr: None,
            mcp_servers: vec![],
            task: None,
            account_id: None,
        })
        .await
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(turn(&h, &second, None, "hi").await, "end_turn");
    assert_eq!(models(&h, &second), vec!["b"], "starts with the remembered model, logged once");
    assert_eq!(models(&h, &first), vec!["a", "b"], "the first Session is unchanged");

    // Remembered across restarts.
    drop(h);
    let h = harness(&dir.path().join("data"), &[], Duration::from_secs(900));
    let folder = dir.path().display().to_string();
    let CommandResult::SessionCreated { session_id: third } = h
        .execute(Command::CreateSession {
            folder,
            agent_id: "fake".into(),
            frontend_id: "inspector".into(),
            title: None,
            branch: None,
            worktree: false,
            new_branch: None,
            pr: None,
            mcp_servers: vec![],
            task: None,
            account_id: None,
        })
        .await
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(turn(&h, &third, None, "hi").await, "end_turn");
    assert_eq!(models(&h, &third), vec!["b"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn agent_that_fails_to_start_reports_its_stderr() {
    let dir = tempfile::tempdir().unwrap();
    let broken = AgentInfo { command: "/bin/sh".into(), args: vec!["-c".into(), "echo 'config missing: API_KEY' >&2; exit 3".into()], ..fake_info() };
    let h = Harness::with_agents(dir.path().join("data"), vec![broken]).unwrap();
    h.register_frontend(FrontendManifest { id: "inspector".into(), name: "I".into(), version: "0".into(), instructions: None, frontend_tools: vec![] });
    let cmd = Command::CreateSession {
        folder: dir.path().display().to_string(),
        agent_id: "fake".into(),
        frontend_id: "inspector".into(),
        title: None,
        branch: None,
        worktree: false,
        new_branch: None,
        pr: None,
        mcp_servers: vec![],
        task: None,
        account_id: None,
    };
    let CommandResult::SessionCreated { session_id } = h.execute(cmd).await.unwrap() else { panic!() };
    let err = h
        .execute(Command::Prompt {
            session_id: session_id.clone(),
            thread_id: None,
            text: "hi".into(),
            attachments: vec![],
            comment_ids: vec![],
            voice_recording_ids: vec![],
            voice_excluded: vec![],
        })
        .await
        .unwrap_err();
    assert!(err.message.contains("exited during startup") && err.message.contains("config missing: API_KEY"), "{err}");
    assert!(h_events(&h, &session_id).iter().any(|k| matches!(k,
        EventKind::AgentProcessState { state: ProcessState::Failed, message: Some(m) } if m.contains("config missing"))));
}

#[tokio::test(flavor = "multi_thread")]
async fn app_events_announce_list_changes_and_attention() {
    let dir = tempfile::tempdir().unwrap();
    let h = harness(&dir.path().join("data"), &[], Duration::from_secs(900));
    let seen = Arc::new(Mutex::new(Vec::new()));
    let s = seen.clone();
    h.subscribe_app(Box::new(move |e: &harness_core::api::AppEvent| {
        s.lock().unwrap().push(serde_json::to_value(e).unwrap());
        true
    }));
    let cmd = Command::CreateSession {
        folder: dir.path().display().to_string(),
        agent_id: "fake".into(),
        frontend_id: "inspector".into(),
        title: None,
        branch: None,
        worktree: false,
        new_branch: None,
        pr: None,
        mcp_servers: vec![],
        task: None,
        account_id: None,
    };
    let CommandResult::SessionCreated { session_id } = h.execute(cmd).await.unwrap() else { panic!() };
    let (_all, mut rx) = collect(&h, &session_id);
    h.execute(Command::Prompt {
        session_id: session_id.clone(),
        thread_id: None,
        text: "needs permission".into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    })
    .await
    .unwrap();
    let e = until(&mut rx, |k| matches!(k, EventKind::PermissionRequested { .. })).await;
    let EventKind::PermissionRequested { request_id, .. } = e.kind else { unreachable!() };
    until(&mut rx, |k| matches!(k, EventKind::SessionStatusChanged { status: SessionStatus::NeedsAttention })).await;
    h.execute(Command::ResolvePermission { session_id: session_id.clone(), request_id, option_id: Some("allow".into()), global: false }).await.unwrap();
    until(&mut rx, |k| matches!(k, EventKind::TurnEnded { .. })).await;
    wait_until("TurnFinished", Duration::from_secs(5), || seen.lock().unwrap().iter().any(|e| e["type"] == "TurnFinished")).await;
    let seen = seen.lock().unwrap().clone();
    assert_eq!(seen[0]["type"], "SessionsChanged");
    assert!(seen.iter().any(|e| e["type"] == "SessionStatus" && e["status"] == "needs_attention" && e["session_id"] == session_id));
    assert!(seen.iter().any(|e| e["type"] == "TurnFinished" && e["stop_reason"] == "end_turn" && e["session_id"] == session_id));
}

#[tokio::test(flavor = "multi_thread")]
async fn warm_up_delivers_config_options_before_the_first_prompt() {
    let (h, sid, _dir) = setup().await;
    let (_all, mut rx) = collect(&h, &sid);
    h.execute(Command::WarmUp { session_id: sid.clone() }).await.unwrap();
    until(&mut rx, |k| matches!(k, EventKind::ConfigOptionsChanged { .. })).await;
    until(&mut rx, |k| matches!(k, EventKind::AgentSessionStarted { .. })).await;
    // A second warm-up and the first prompt reuse the same Agent Session.
    h.execute(Command::WarmUp { session_id: sid.clone() }).await.unwrap();
    assert_eq!(turn(&h, &sid, None, "hi").await, "end_turn");
    assert_eq!(boundaries(&h, &sid), vec![Boundary::Initial]);
}

/// Resuming can take longer than the idle timeout: the watchdog must not stop the Agent a prompt is
/// still starting (it did, so the prompt failed with "error" on slow machines).
#[tokio::test(flavor = "multi_thread")]
async fn a_slow_resume_is_not_stopped_as_idle() {
    let (h, sid, _dir) = setup_with(&["--resume", "--resume-delay-ms=600"], Duration::from_millis(200)).await;
    turn(&h, &sid, None, "hi").await;
    wait_until("the idle Agent to stop", Duration::from_secs(5), || {
        h_events(&h, &sid).iter().any(|k| matches!(k, EventKind::AgentProcessState { state: ProcessState::Stopped, .. }))
    })
    .await;
    let back = turn(&h, &sid, None, "back").await;
    assert_eq!(back, "end_turn", "{:#?}", h_events(&h, &sid));
    assert_eq!(boundaries(&h, &sid), vec![Boundary::Initial, Boundary::Resumed]);
}

#[tokio::test(flavor = "multi_thread")]
async fn warm_up_does_not_resume_a_stopped_agent() {
    let (h, sid, _dir) = setup_with(&["--resume"], Duration::from_millis(200)).await;
    turn(&h, &sid, None, "hi").await;
    wait_until("the idle Agent to stop", Duration::from_secs(5), || {
        h_events(&h, &sid).iter().any(|k| matches!(k, EventKind::AgentProcessState { state: ProcessState::Stopped, .. }))
    })
    .await;
    h.execute(Command::WarmUp { session_id: sid.clone() }).await.unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(boundaries(&h, &sid), vec![Boundary::Initial]);
    let back = turn(&h, &sid, None, "back").await;
    assert_eq!(back, "end_turn", "{:#?}", h_events(&h, &sid));
    assert_eq!(boundaries(&h, &sid), vec![Boundary::Initial, Boundary::Resumed]);
}

#[tokio::test(flavor = "multi_thread")]
async fn warm_up_racing_the_first_prompt_opens_one_agent_session() {
    let (h, sid, _dir) = setup().await;
    let (a, b) = tokio::join!(
        h.execute(Command::WarmUp { session_id: sid.clone() }),
        h.execute(Command::Prompt {
            session_id: sid.clone(),
            thread_id: None,
            text: "hi".into(),
            attachments: vec![],
            comment_ids: vec![],
            voice_recording_ids: vec![],
            voice_excluded: vec![]
        })
    );
    a.unwrap();
    b.unwrap();
    assert_eq!(turn(&h, &sid, None, "again").await, "end_turn");
    assert_eq!(boundaries(&h, &sid), vec![Boundary::Initial]);
}

fn b64(bytes: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn turn_attachments(h: &Harness, sid: &str) -> Vec<Attachment> {
    h_events(h, sid)
        .into_iter()
        .filter_map(|k| match k {
            EventKind::TurnStarted { attachments, .. } => Some(attachments),
            _ => None,
        })
        .next_back()
        .unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn pasted_image_is_stored_and_sent() {
    let (h, sid, dir) = setup_with(&["--images"], Duration::from_secs(900)).await;
    let png = b"\x89PNG fake".to_vec();
    let image = AttachmentInput::Data { name: "my shot.png".into(), mime: "image/png".into(), data: b64(&png) };
    assert_eq!(turn_with(&h, &sid, None, "look", vec![image]).await, "end_turn");
    assert!(h_events(&h, &sid).iter().any(|k| matches!(k, EventKind::AgentCapabilities { image: true, embedded_context: true })));

    let [a] = &turn_attachments(&h, &sid)[..] else { panic!() };
    assert_eq!((a.name.as_str(), a.mime.as_str(), a.kind), ("my shot.png", "image/png", AttachmentKind::Image));
    let stored = std::path::Path::new(&a.path);
    let attachments_dir = dir.path().join("data/sessions").join(&sid).join("attachments").canonicalize().unwrap();
    assert_eq!(stored.parent().unwrap(), attachments_dir);
    assert!(a.path.ends_with("-my_shot.png"), "{}", a.path);
    assert_eq!(std::fs::read(stored).unwrap(), png);
    assert!(texts(&h, &sid).iter().any(|t| t.starts_with("blocks: text,image")), "{:?}", texts(&h, &sid));

    let read = |path: String| h.execute(Command::ReadAttachment { session_id: sid.clone(), path });
    let CommandResult::Attachment { mime, data } = read(a.path.clone()).await.unwrap() else { panic!() };
    assert_eq!((mime.as_str(), data), ("image/png", b64(&png)));
    std::fs::write(dir.path().join("secret.txt"), "x").unwrap();
    assert!(read(dir.path().join("secret.txt").display().to_string()).await.is_err());
    assert!(read(format!("{}/../session.json", attachments_dir.display())).await.is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn image_is_refused_when_the_agent_does_not_accept_images() {
    let (h, sid, dir) = setup().await;
    let image = AttachmentInput::Data { name: "a.png".into(), mime: "image/png".into(), data: b64(b"png") };
    let err = h
        .execute(Command::Prompt {
            session_id: sid.clone(),
            thread_id: None,
            text: "look".into(),
            attachments: vec![image],
            comment_ids: vec![],
            voice_recording_ids: vec![],
            voice_excluded: vec![],
        })
        .await
        .unwrap_err();
    assert!(err.message.contains("Fake does not accept images."), "{err}");
    assert!(!h_events(&h, &sid).iter().any(|k| matches!(k, EventKind::TurnStarted { .. })));
    assert!(!dir.path().join("data/sessions").join(&sid).join("attachments").exists());
    assert!(h_events(&h, &sid).iter().any(|k| matches!(k, EventKind::AgentCapabilities { image: false, .. })));
}

#[tokio::test(flavor = "multi_thread")]
async fn files_are_linked_inside_the_folder_and_embedded_outside() {
    let (h, sid, dir) = setup_with(&["--images"], Duration::from_secs(900)).await;
    let inside = dir.path().join("notes.md");
    std::fs::write(&inside, "# notes").unwrap();
    let other = tempfile::tempdir().unwrap();
    let outside = other.path().join("ext.txt");
    std::fs::write(&outside, "outside").unwrap();
    let inputs = [&inside, &outside].map(|p| AttachmentInput::Path { path: p.display().to_string() }).to_vec();
    assert_eq!(turn_with(&h, &sid, None, "", inputs).await, "end_turn");
    assert!(texts(&h, &sid).iter().any(|t| t.starts_with("blocks: resource_link,resource")), "{:?}", texts(&h, &sid));
    let got = turn_attachments(&h, &sid);
    let paths: Vec<String> = [&inside, &outside].map(|p| p.canonicalize().unwrap().display().to_string()).to_vec();
    assert_eq!(got.iter().map(|a| a.path.clone()).collect::<Vec<_>>(), paths, "files are not copied");
    assert!(got.iter().all(|a| a.kind == AttachmentKind::File));
    assert_eq!(got[0].mime, "text/markdown");

    let missing = AttachmentInput::Path { path: dir.path().join("nope.txt").display().to_string() };
    let err = h
        .execute(Command::Prompt {
            session_id: sid.clone(),
            thread_id: None,
            text: "x".into(),
            attachments: vec![missing],
            comment_ids: vec![],
            voice_recording_ids: vec![],
            voice_excluded: vec![],
        })
        .await
        .unwrap_err();
    assert!(err.message.contains("nope.txt"), "{err}");
}

#[tokio::test(flavor = "multi_thread")]
async fn pasted_markdown_is_stored_and_embedded() {
    // The Quick overlay's window context (ADR 0022 Phase 3): the text stays as typed, the context is a file.
    let (h, sid, _dir) = setup_with(&[], Duration::from_secs(900)).await;
    let md = "# Window context\n\n- App: Café\n";
    let input = AttachmentInput::Data { name: "Context - Google Chrome · github.com.md".into(), mime: "text/markdown".into(), data: b64(md.as_bytes()) };
    assert_eq!(turn_with(&h, &sid, None, "what is this?", vec![input]).await, "end_turn");
    assert!(texts(&h, &sid).iter().any(|t| t.starts_with("blocks: text,resource")), "{:?}", texts(&h, &sid));
    let got = turn_attachments(&h, &sid);
    assert_eq!(got.len(), 1);
    assert_eq!((got[0].name.as_str(), got[0].mime.as_str(), got[0].kind), ("Context - Google Chrome · github.com.md", "text/markdown", AttachmentKind::File));
    assert_eq!(std::fs::read_to_string(&got[0].path).unwrap(), md);
}

async fn quick_session(h: &Harness) -> String {
    let CommandResult::SessionCreated { session_id } = h
        .execute(Command::CreateQuickSession { agent_id: "fake".into(), frontend_id: "inspector".into(), title: None, mcp_servers: vec![], account_id: None })
        .await
        .unwrap()
    else {
        panic!()
    };
    session_id
}

async fn summary(h: &Harness, sid: &str) -> Option<harness_core::api::SessionSummary> {
    let CommandResult::Sessions { sessions } = h.execute(Command::ListSessions).await.unwrap() else { panic!() };
    sessions.into_iter().find(|s| s.id == sid)
}

#[tokio::test]
async fn quick_session_gets_its_own_empty_folder() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let h = harness(&data, &[], Duration::from_secs(900));
    let sid = quick_session(&h).await;
    let s = summary(&h, &sid).await.unwrap();
    assert!(s.quick);
    assert_eq!(s.title, "New Quick Session");
    assert_eq!(std::fs::canonicalize(&s.folder).unwrap(), std::fs::canonicalize(data.join("quick").join(&sid)).unwrap());
    assert_eq!(std::fs::read_dir(&s.folder).unwrap().count(), 0);
    assert!(s.workspace.repo_root.is_none());
}

#[tokio::test]
async fn session_folder_that_becomes_a_repo_gets_git() {
    let dir = tempfile::tempdir().unwrap();
    let h = harness(&dir.path().join("data"), &[], Duration::from_secs(900));
    let sid = quick_session(&h).await;
    let s = summary(&h, &sid).await.unwrap();
    assert!(s.workspace.repo_root.is_none());
    let git = std::process::Command::new("git").args(["init", "-q", "-b", "main"]).current_dir(&s.folder).status().unwrap();
    assert!(git.success());
    let s = summary(&h, &sid).await.unwrap();
    assert_eq!(s.workspace.repo_root.as_deref(), Some(s.folder.as_str()));
    assert_eq!(s.workspace.branch.as_deref(), Some("main"));
    let CommandResult::GitStatus { status } = h.execute(Command::GitStatus { session_id: sid.clone() }).await.unwrap() else {
        panic!("expected GitStatus");
    };
    assert_eq!(status.branch.as_deref(), Some("main"));

    // No commits yet: all changes and uncommitted changes both show every file as added.
    std::fs::write(std::path::Path::new(&s.folder).join("a.txt"), "hi\n").unwrap();
    for from in [None, Some("HEAD".to_owned())] {
        let CommandResult::Diff { diff } = h.execute(Command::GitDiff { session_id: sid.clone(), from, to: None }).await.unwrap() else {
            panic!("expected Diff");
        };
        assert_eq!(diff.files.iter().map(|f| (f.path.as_str(), f.status.as_str())).collect::<Vec<_>>(), [("a.txt", "A")]);
    }
    let CommandResult::GitLog { commits } = h.execute(Command::GitLog { session_id: sid.clone() }).await.unwrap() else {
        panic!("expected GitLog");
    };
    assert!(commits.is_empty());
}

#[tokio::test]
async fn quick_session_title_comes_from_the_first_prompt_then_the_agent() {
    let dir = tempfile::tempdir().unwrap();
    let h = harness(&dir.path().join("data"), &[], Duration::from_secs(900));
    let sid = quick_session(&h).await;
    turn(&h, &sid, None, "  \nhow do lifetimes compare to generics in a longer sentence\nsecond line").await;
    assert_eq!(summary(&h, &sid).await.unwrap().title, "how do lifetimes compare to generics in…");
    // The second prompt keeps the title.
    turn(&h, &sid, None, "another question").await;
    assert_eq!(summary(&h, &sid).await.unwrap().title, "how do lifetimes compare to generics in…");
    // The fake Agent sends a title when the prompt asks for one.
    turn(&h, &sid, None, "title please").await;
    assert_eq!(summary(&h, &sid).await.unwrap().title, "Fake title");
}

#[tokio::test]
async fn quick_session_is_used_once_frontend_data_is_written() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let h = harness(&data, &[], Duration::from_secs(900));
    // Drawn on (e.g. a canvas): used, so the Session list shows it.
    let drawn = quick_session(&h).await;
    assert!(summary(&h, &drawn).await.unwrap().unused);
    h.execute(Command::FrontendWrite { session_id: drawn.clone(), path: "canvas.json".into(), content: "{}".into(), base_hash: None }).await.unwrap();
    assert!(!summary(&h, &drawn).await.unwrap().unused);
    // The first prompt still gives the title.
    turn(&h, &drawn, None, "hello there").await;
    assert_eq!(summary(&h, &drawn).await.unwrap().title, "hello there");

    // A file pasted from another board (FrontendCopyFiles) uses it too.
    let pasted = quick_session(&h).await;
    let files = data.join("sessions").join(&drawn).join("frontend/canvas/files");
    std::fs::create_dir_all(&files).unwrap();
    std::fs::write(files.join("map.txt"), "map").unwrap();
    h.execute(Command::FrontendCopyFiles {
        session_id: pasted.clone(),
        dir: "canvas/files".into(),
        from_session_id: drawn.clone(),
        paths: vec!["canvas/files/map.txt".into()],
    })
    .await
    .unwrap();
    assert!(!summary(&h, &pasted).await.unwrap().unused);

    // Data written before this rule: the Session is used from the next start on.
    let old = quick_session(&h).await;
    std::fs::write(data.join("sessions").join(&old).join("frontend").join("canvas.json"), "{}").unwrap();
    assert!(summary(&h, &old).await.unwrap().unused);
    drop(h);
    let h2 = harness(&data, &[], Duration::from_secs(900));
    assert!(!summary(&h2, &old).await.unwrap().unused);
}

#[tokio::test]
async fn quick_session_is_unused_until_the_first_prompt_whatever_its_title() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let h = harness(&data, &[], Duration::from_secs(900));
    let plain = quick_session(&h).await;
    let CommandResult::SessionCreated { session_id: named } = h
        .execute(Command::CreateQuickSession {
            agent_id: "fake".into(),
            frontend_id: "inspector".into(),
            title: Some("Mine".into()),
            mcp_servers: vec![],
            account_id: None,
        })
        .await
        .unwrap()
    else {
        panic!()
    };
    assert!(summary(&h, &plain).await.unwrap().unused);
    assert!(summary(&h, &named).await.unwrap().unused);
    // A custom title does not make it used; a prompt does, and the title stays.
    turn(&h, &named, None, "hello").await;
    let s = summary(&h, &named).await.unwrap();
    assert!(!s.unused);
    assert_eq!(s.title, "Mine");
    assert!(summary(&h, &plain).await.unwrap().unused);
    drop(h);

    // After a restart the used one is still used (the unused leftover is removed).
    let h = harness(&data, &[], Duration::from_secs(900));
    assert!(!summary(&h, &named).await.unwrap().unused);
    assert!(summary(&h, &plain).await.is_none());
}

#[tokio::test]
async fn a_first_prompt_on_a_side_thread_uses_the_session_and_announces_it() {
    let dir = tempfile::tempdir().unwrap();
    let h = harness(&dir.path().join("data"), &[], Duration::from_secs(900));
    let sid = quick_session(&h).await;
    let seen = Arc::new(Mutex::new(Vec::new()));
    let s = seen.clone();
    h.subscribe_app(Box::new(move |e: &harness_core::api::AppEvent| {
        if let harness_core::api::AppEvent::SessionStatus { unused, title, .. } = e {
            s.lock().unwrap().push((*unused, title.clone()));
        }
        true
    }));
    let (side, _) = start_side(&h, &sid, None, ThreadStart::Fresh).await;
    turn(&h, &sid, Some(side), "hello").await;
    // No title from a Side Thread prompt, but `unused` changed and is announced; never `true` after.
    let seen = seen.lock().unwrap().clone();
    assert!(!seen.is_empty());
    assert!(seen.iter().all(|(unused, title)| !unused && title == "New Quick Session"));
    assert!(!summary(&h, &sid).await.unwrap().unused);
}

#[tokio::test]
async fn other_sessions_are_not_unused() {
    let (h, sid, _dir) = setup().await;
    assert!(!summary(&h, &sid).await.unwrap().unused);
}

#[tokio::test]
async fn quick_session_with_a_given_title_keeps_it() {
    let dir = tempfile::tempdir().unwrap();
    let h = harness(&dir.path().join("data"), &[], Duration::from_secs(900));
    let CommandResult::SessionCreated { session_id: sid } = h
        .execute(Command::CreateQuickSession {
            agent_id: "fake".into(),
            frontend_id: "inspector".into(),
            title: Some("Mine".into()),
            mcp_servers: vec![],
            account_id: None,
        })
        .await
        .unwrap()
    else {
        panic!()
    };
    turn(&h, &sid, None, "hello").await;
    assert_eq!(summary(&h, &sid).await.unwrap().title, "Mine");
}

#[tokio::test]
async fn discard_removes_only_an_unused_quick_session() {
    let dir = tempfile::tempdir().unwrap();
    let h = harness(&dir.path().join("data"), &[], Duration::from_secs(900));
    let discard = |sid: String| Command::DiscardEmptySession { session_id: sid };

    // Unused: removed, with its folder.
    let empty = quick_session(&h).await;
    let folder = summary(&h, &empty).await.unwrap().folder;
    h.execute(discard(empty.clone())).await.unwrap();
    assert!(summary(&h, &empty).await.is_none());
    assert!(!std::path::Path::new(&folder).exists());
    // Unknown id: nothing happens.
    h.execute(discard(empty)).await.unwrap();

    // After a prompt: kept.
    let used = quick_session(&h).await;
    turn(&h, &used, None, "hello").await;
    h.execute(discard(used.clone())).await.unwrap();
    assert!(summary(&h, &used).await.is_some());

    // A file in the folder (the terminal can add one): kept.
    let with_file = quick_session(&h).await;
    let folder = summary(&h, &with_file).await.unwrap().folder;
    std::fs::write(std::path::Path::new(&folder).join("notes.txt"), "x").unwrap();
    h.execute(discard(with_file.clone())).await.unwrap();
    assert!(summary(&h, &with_file).await.is_some());

    // Frontend data (e.g. a canvas drawn on) in the Session Directory: kept.
    let drawn = quick_session(&h).await;
    h.execute(Command::FrontendWrite { session_id: drawn.clone(), path: "canvas.json".into(), content: "{}".into(), base_hash: None }).await.unwrap();
    h.execute(discard(drawn.clone())).await.unwrap();
    assert!(summary(&h, &drawn).await.is_some());

    // A Session with a folder from the user: kept, and its folder too.
    let (h2, normal, tmp) = setup().await;
    h2.execute(discard(normal.clone())).await.unwrap();
    assert!(summary(&h2, &normal).await.is_some());
    assert!(tmp.path().exists());
}

#[tokio::test]
async fn deleting_a_quick_session_removes_its_folder_and_archiving_keeps_it() {
    let dir = tempfile::tempdir().unwrap();
    let h = harness(&dir.path().join("data"), &[], Duration::from_secs(900));
    let sid = quick_session(&h).await;
    turn(&h, &sid, None, "hello").await;
    let folder = summary(&h, &sid).await.unwrap().folder;
    let file = std::path::Path::new(&folder).join("notes.txt");
    std::fs::write(&file, "x").unwrap();

    h.execute(Command::ArchiveSession { session_id: sid.clone() }).await.unwrap();
    assert!(file.exists());
    h.execute(Command::UnarchiveSession { session_id: sid.clone() }).await.unwrap();
    h.execute(Command::DeleteSession { session_id: sid.clone(), force: false }).await.unwrap();
    assert!(summary(&h, &sid).await.is_none());
    assert!(!std::path::Path::new(&folder).exists());
}

#[tokio::test]
async fn deleting_a_session_keeps_a_folder_that_is_not_named_after_it() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let h = harness(&data, &[], Duration::from_secs(900));
    let sid = quick_session(&h).await;
    drop(h);
    // Bad metadata: a quick Session that points at a folder of the user.
    let other = dir.path().join("precious");
    std::fs::create_dir_all(&other).unwrap();
    let path = data.join("sessions").join(&sid).join("session.json");
    let mut meta: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    meta["folder"] = other.display().to_string().into();
    meta["awaiting_first_prompt"] = false.into();
    std::fs::write(&path, serde_json::to_vec(&meta).unwrap()).unwrap();

    let h = harness(&data, &[], Duration::from_secs(900));
    h.execute(Command::DeleteSession { session_id: sid, force: false }).await.unwrap();
    assert!(other.exists());
}

#[tokio::test]
async fn startup_removes_unused_quick_sessions_only() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let h = harness(&data, &[], Duration::from_secs(900));
    let empty = quick_session(&h).await;
    let empty_folder = summary(&h, &empty).await.unwrap().folder;
    let used = quick_session(&h).await;
    turn(&h, &used, None, "hello").await;
    drop(h);

    let h = harness(&data, &[], Duration::from_secs(900));
    assert!(summary(&h, &empty).await.is_none());
    assert!(!std::path::Path::new(&empty_folder).exists());
    let kept = summary(&h, &used).await.unwrap();
    assert!(kept.quick);
    assert_eq!(kept.title, "hello");
}

// Fault injection: an Agent that misbehaves must never wedge or corrupt the Session.

/// Waits (up to a few seconds) until `f` holds for the Session's log.
async fn wait_for(h: &Harness, sid: &str, what: &str, f: impl Fn(&[EventKind]) -> bool) {
    wait_until(what, Duration::from_secs(5), || f(&h_events(h, sid))).await;
}

fn turn_ends(log: &[EventKind]) -> usize {
    log.iter().filter(|k| matches!(k, EventKind::TurnEnded { .. })).count()
}

#[tokio::test(flavor = "multi_thread")]
async fn malformed_json_from_the_agent_ends_the_turn_and_the_session_recovers() {
    let (h, sid, _dir) = setup_with(&["--resume"], Duration::from_secs(900)).await;
    // By design a line that is not JSON-RPC is skipped by the ACP connection, so the Turn goes on
    // and ends normally; nothing after it is lost.
    assert_eq!(turn(&h, &sid, None, "fault-malformed").await, "end_turn");
    assert!(texts(&h, &sid).concat().contains(" after"));
    // The Session is usable.
    assert_eq!(turn(&h, &sid, None, "hi").await, "end_turn");
    assert_eq!(status_of(&h).await, SessionStatus::Idle);
}

#[tokio::test(flavor = "multi_thread")]
async fn cancel_ends_a_turn_the_agent_never_answers() {
    let (h, sid, _dir) = setup_with(&["--resume"], Duration::from_secs(900)).await;
    h.execute(Command::Prompt {
        session_id: sid.clone(),
        thread_id: None,
        text: "fault-hang".into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    })
    .await
    .unwrap();
    wait_for(&h, &sid, "the Turn to be under way", |l| l.iter().any(|k| matches!(k, EventKind::AgentMessageChunk { .. }))).await;
    assert_eq!(status_of(&h).await, SessionStatus::Working);
    h.execute(Command::Cancel { session_id: sid.clone(), thread_id: None }).await.unwrap();
    wait_for(&h, &sid, "the Turn to end", |l| turn_ends(l) == 1).await;
    let stop = h_events(&h, &sid).into_iter().find_map(|k| if let EventKind::TurnEnded { stop_reason, .. } = k { Some(stop_reason) } else { None });
    assert_eq!(stop.as_deref(), Some("cancelled"));
    assert_eq!(status_of(&h).await, SessionStatus::Idle);
    // The stopped Agent comes back with the next prompt.
    assert_eq!(turn(&h, &sid, None, "hi").await, "end_turn");
}

#[tokio::test(flavor = "multi_thread")]
async fn huge_tool_output_is_logged_and_the_session_stays_responsive() {
    let (h, sid, _dir) = setup().await;
    assert_eq!(turn(&h, &sid, None, "fault-big").await, "end_turn");
    let size = h_events(&h, &sid)
        .iter()
        .find_map(|k| match k {
            EventKind::ToolCallUpdate { raw_output: Some(o), .. } => o["stdout"].as_str().map(str::len),
            _ => None,
        })
        .expect("the update is logged");
    assert_eq!(size, 10 * 1024 * 1024);
    let started = std::time::Instant::now();
    assert_eq!(turn(&h, &sid, None, "hi").await, "end_turn");
    assert!(started.elapsed() < Duration::from_secs(5), "the next Turn is not slowed down");
}

#[tokio::test(flavor = "multi_thread")]
async fn permission_request_after_cancel_does_not_stay_pending() {
    let (h, sid, _dir) = setup().await;
    h.execute(Command::Prompt {
        session_id: sid.clone(),
        thread_id: None,
        text: "fault-late-permission".into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    })
    .await
    .unwrap();
    wait_for(&h, &sid, "the tool call", |l| l.iter().any(|k| matches!(k, EventKind::ToolCall { .. }))).await;
    h.execute(Command::Cancel { session_id: sid.clone(), thread_id: None }).await.unwrap();
    // The Agent asks only now. Nobody is left to answer: the Harness answers "cancelled" itself.
    wait_for(&h, &sid, "the Turn to end", |l| turn_ends(l) == 1).await;
    assert_eq!(status_of(&h).await, SessionStatus::Idle);
    let log = h_events(&h, &sid);
    let requested = log.iter().filter(|k| matches!(k, EventKind::PermissionRequested { .. })).count();
    let resolved = log.iter().filter(|k| matches!(k, EventKind::PermissionResolved { .. })).count();
    assert_eq!(requested, resolved, "no request is left unanswered in the log");
    assert!(!log.iter().any(|k| matches!(k, EventKind::SessionStatusChanged { status: SessionStatus::NeedsAttention })));
    assert_eq!(turn(&h, &sid, None, "hi").await, "end_turn");
}

#[tokio::test(flavor = "multi_thread")]
async fn session_log_survives_a_crash_mid_append() {
    let (h, sid, dir) = setup_with(&["--resume"], Duration::from_secs(900)).await;
    assert_eq!(turn(&h, &sid, None, "hi").await, "end_turn");
    let before = events(&h, &sid);
    let last_seq = before.last().unwrap().seq;
    drop(h);

    // A crash mid-append leaves a final line without its newline.
    let log_path = dir.path().join("data/sessions").join(&sid).join("log.jsonl");
    {
        use std::io::Write;
        let mut f = std::fs::OpenOptions::new().append(true).open(&log_path).unwrap();
        write!(f, "{{\"seq\":{},\"ts_ms\":1,\"kind\":{{\"type\":\"AgentMessageCh", last_seq + 1).unwrap();
    }
    let h2 = harness(&dir.path().join("data"), &["--resume"], Duration::from_secs(900));
    let after = events(&h2, &sid);
    // Every complete Event, nothing else; opening a log whose Agent was running adds its `Stopped`.
    let seqs = |evs: &[Event]| evs.iter().map(|e| e.seq).collect::<Vec<_>>();
    assert_eq!(seqs(&after[..before.len()]), seqs(&before));
    assert_eq!(kinds(&after[..before.len()]), kinds(&before));
    assert!(after[before.len()..].iter().all(|e| matches!(e.kind, EventKind::AgentProcessState { state: ProcessState::Stopped, .. })));
    assert_eq!(after.len(), before.len() + 1);
    // Appends continue with the next seq, on a clean line.
    assert_eq!(turn(&h2, &sid, None, "again").await, "end_turn");
    let seqs: Vec<u64> = events(&h2, &sid).iter().map(|e| e.seq).collect();
    assert_eq!(seqs, (0..seqs.len() as u64).collect::<Vec<_>>(), "contiguous seq");
    assert_eq!(seqs[before.len()], last_seq + 1, "the seq continues after the last complete Event");
    drop(h2);
    let text = std::fs::read_to_string(&log_path).unwrap();
    assert!(text.ends_with('\n') && text.lines().all(|l| serde_json::from_str::<serde_json::Value>(l).is_ok()), "the file holds only whole lines");
}

/// ADR 0021: a Session Log a newer Harness wrote opens read-only. The Session stays in the list,
/// and a prompt is refused before anything starts.
#[tokio::test(flavor = "multi_thread")]
async fn a_log_from_a_newer_harness_stays_listed_and_refuses_prompts() {
    use std::io::Write as _;
    let (h, sid, dir) = setup().await;
    turn(&h, &sid, None, "hi").await;
    let next = events(&h, &sid).len();
    drop(h);
    let data = dir.path().join("data");
    let log = data.join("sessions").join(&sid).join("log.jsonl");
    // The newer Harness quit while its Agent ran (quitting logs nothing), after an Event this
    // build cannot read.
    let line =
        |seq: usize, v: u32, kind: &str| format!("{{\"v\":{v},\"seq\":{seq},\"session_id\":\"{sid}\",\"thread_id\":null,\"ts_ms\":5,\"kind\":{kind}}}\n");
    let tail = [line(next, 1, r#"{"type":"AgentProcessState","state":"ready","message":null}"#), line(next + 1, 99, r#"{"type":"Shiny"}"#)].concat();
    std::fs::OpenOptions::new().append(true).open(&log).unwrap().write_all(tail.as_bytes()).unwrap();
    let _ = std::fs::remove_file(log.with_extension("checkpoint.json"));
    let before = std::fs::read(&log).unwrap();

    let h2 = harness(&data, &[], Duration::from_secs(900));
    let CommandResult::Sessions { sessions } = h2.execute(Command::ListSessions).await.unwrap() else { panic!() };
    assert!(sessions.iter().any(|s| s.id == sid), "the Session is still listed");
    assert_eq!(events(&h2, &sid).len(), next + 2, "and its Events can be read");

    let prompt = Command::Prompt {
        session_id: sid.clone(),
        thread_id: None,
        text: "again".into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    };
    let e = h2.execute(prompt).await.unwrap_err();
    assert_eq!(e.code, harness_core::api::ErrorCode::Conflict, "{e}");
    assert!(e.message.contains("newer version"), "{e}");
    let side = Command::StartSideThread { session_id: sid.clone(), seed: None, source: ThreadStart::Fresh, mode: None, anchor: None };
    assert_eq!(h2.execute(side).await.unwrap_err().code, harness_core::api::ErrorCode::Conflict);
    h2.execute(Command::WarmUp { session_id: sid.clone() }).await.unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    let CommandResult::Sessions { sessions } = h2.execute(Command::ListSessions).await.unwrap() else { panic!() };
    assert_eq!(sessions.iter().find(|s| s.id == sid).unwrap().status, SessionStatus::Idle, "no Agent was started");
    assert_eq!(std::fs::read(&log).unwrap(), before, "the log is untouched");
}

/// Asks a plan approval (`spoof switch_mode`) and rejects it; returns its `mode_before`.
async fn plan_mode_before(h: &Harness, sid: &str) -> Option<String> {
    let (_all, mut rx) = collect(h, sid);
    h.execute(Command::Prompt {
        session_id: sid.into(),
        thread_id: None,
        text: "spoof switch_mode Ready to code?".into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    })
    .await
    .unwrap();
    // Earlier plan requests replay: take the one still pending.
    let pending = |k: &EventKind| match k {
        EventKind::PermissionRequested { plan: Some(_), request_id, .. } => {
            !h_events(h, sid).iter().any(|r| matches!(r, EventKind::PermissionResolved { request_id: q, .. } if q == request_id))
        }
        _ => false,
    };
    let e = until(&mut rx, pending).await;
    let EventKind::PermissionRequested { request_id, mode_before, .. } = e.kind else { unreachable!() };
    h.execute(Command::ResolvePermission { session_id: sid.into(), request_id, option_id: Some("reject".into()), global: false }).await.unwrap();
    until(&mut rx, |k| matches!(k, EventKind::TurnEnded { .. })).await;
    mode_before
}

fn last_config_mode(h: &Harness, sid: &str) -> Option<harness_core::api::ModeInfo> {
    h_events(h, sid).into_iter().rev().find_map(|k| match k {
        EventKind::ConfigOptionsChanged { mode, .. } => mode,
        _ => None,
    })
}

fn last_mode_changed(h: &Harness, sid: &str) -> Option<harness_core::api::ModeInfo> {
    h_events(h, sid).into_iter().rev().find_map(|k| match k {
        EventKind::ModeChanged { mode, .. } => mode,
        _ => None,
    })
}

fn mode(id: &str, name: Option<&str>, plan: bool) -> Option<harness_core::api::ModeInfo> {
    Some(harness_core::api::ModeInfo { id: id.into(), name: name.map(str::to_owned), plan })
}

#[tokio::test(flavor = "multi_thread")]
async fn config_option_agent_reports_typed_mode_and_mode_before() {
    let (h, sid, _dir) = setup_with(&["--plan-mode"], Duration::from_secs(900)).await;
    turn(&h, &sid, None, "hello").await;
    assert_eq!(last_config_mode(&h, &sid), mode("auto", Some("Auto"), false));
    assert_eq!(plan_mode_before(&h, &sid).await.as_deref(), Some("auto"));

    h.execute(Command::SetConfigOption { session_id: sid.clone(), thread_id: None, config_id: "mode".into(), value: "plan".into() }).await.unwrap();
    assert_eq!(last_config_mode(&h, &sid), mode("plan", Some("Plan"), true), "the plan mode is flagged by core");
    // The plan mode is not what to switch back to.
    assert_eq!(plan_mode_before(&h, &sid).await.as_deref(), Some("auto"));

    h.execute(Command::SetConfigOption { session_id: sid.clone(), thread_id: None, config_id: "mode".into(), value: "default".into() }).await.unwrap();
    assert_eq!(last_config_mode(&h, &sid), mode("default", Some("Manual"), false));
    assert_eq!(plan_mode_before(&h, &sid).await.as_deref(), Some("default"));
}

#[tokio::test(flavor = "multi_thread")]
async fn legacy_mode_agent_reports_typed_mode_and_mode_before() {
    let (h, sid, _dir) = setup_with(&["--legacy-modes"], Duration::from_secs(900)).await;
    turn(&h, &sid, None, "hello").await;
    assert!(h_events(&h, &sid).iter().all(|k| !matches!(k, EventKind::ConfigOptionsChanged { .. })), "no config options");
    assert_eq!(last_mode_changed(&h, &sid), mode("default", Some("Manual"), false));
    assert_eq!(plan_mode_before(&h, &sid).await.as_deref(), Some("default"));

    h.execute(Command::SetMode { session_id: sid.clone(), thread_id: None, mode_id: "plan".into() }).await.unwrap();
    assert_eq!(last_mode_changed(&h, &sid), mode("plan", Some("Plan"), true), "named and flagged by core");
    // Every ModeChanged carries the name (the Agent's own update and the one core logs after set_mode).
    let all: Vec<_> = h_events(&h, &sid).into_iter().filter_map(|k| if let EventKind::ModeChanged { mode, .. } = k { Some(mode) } else { None }).collect();
    assert!(all.len() >= 3 && all.iter().all(|m| m.as_ref().is_some_and(|m| m.name.is_some())), "{all:?}");
    assert_eq!(plan_mode_before(&h, &sid).await.as_deref(), Some("default"), "plan is never the mode to return to");
}

#[tokio::test(flavor = "multi_thread")]
async fn usage_update_carries_typed_numbers() {
    let (h, sid, _dir) = setup().await;
    turn(&h, &sid, None, "report usage").await;
    let usage = h_events(&h, &sid).into_iter().find_map(|k| match k {
        EventKind::UsageUpdated { used, size, .. } => Some((used, size)),
        _ => None,
    });
    assert_eq!(usage, Some((Some(1200), Some(200000))));
}

// ---------- blocking work stays off the async workers ----------

/// Views subscribe from other threads while Turns stream; each gets every `seq` from the one it
/// asked for, exactly once and in order: no gap and no duplicate at the replay-to-live hand-over.
async fn subscribers_during_turns(h: &Arc<Harness>, sid: &str, turns: usize) {
    type Seqs = Arc<Mutex<Vec<u64>>>;
    let views: Arc<Mutex<Vec<(u64, Seqs)>>> = Default::default();
    let spawner = {
        let (h, sid, views) = (h.clone(), sid.to_owned(), views.clone());
        tokio::spawn(async move {
            for i in 0..30u64 {
                let seqs: Seqs = Default::default();
                let (s, hh, id) = (seqs.clone(), h.clone(), sid.clone());
                let from = if i % 3 == 0 { 0 } else { i / 2 };
                tokio::task::spawn_blocking(move || {
                    hh.subscribe_session(
                        &id,
                        from,
                        Box::new(move |e: &Event| {
                            s.lock().unwrap().push(e.seq);
                            true
                        }),
                    )
                    .unwrap()
                })
                .await
                .unwrap();
                views.lock().unwrap().push((from, seqs));
                tokio::time::sleep(Duration::from_millis(7)).await;
            }
        })
    };
    for _ in 0..turns {
        turn(h, sid, None, "use a tool").await;
    }
    spawner.await.unwrap();
    let last = events(h, sid).last().unwrap().seq;
    let views = views.lock().unwrap().clone();
    for (from, view) in &views {
        wait_until("a view to catch up", Duration::from_secs(10), || view.lock().unwrap().last() == Some(&last)).await;
        let seqs = view.lock().unwrap().clone();
        assert!(seqs.iter().copied().eq(*from..=last), "view from {from} saw {seqs:?}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn subscribing_during_streaming_turns_sees_every_seq_once() {
    let (h, sid, _dir) = setup().await;
    subscribers_during_turns(&h, &sid, 8).await;
}

/// The same on a Harness that was reopened: the log is not in memory yet, so the first subscribe
/// parses it while the Turn streams.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn subscribing_to_an_unloaded_log_during_a_turn_sees_every_seq_once() {
    let (h, sid, dir) = setup_with(&["--resume"], Duration::from_secs(900)).await;
    for _ in 0..2 {
        turn(&h, &sid, None, "use a tool").await;
    }
    drop(h);
    let reopened = harness(&dir.path().join("data"), &["--resume"], Duration::from_secs(900));
    subscribers_during_turns(&reopened, &sid, 4).await;
}

/// A task under a topic, with a body, an upstream link, an asset and a sibling; its origin Session
/// has a note and one Turn.
async fn task_fixture(h: &Harness, origin: &str) -> String {
    use harness_core::api::TaskUpstream;
    turn(h, origin, None, "plan the cache work").await;
    h.execute(Command::WriteNote { session_id: origin.into(), content: "Note: keep the old API".into(), base_hash: None }).await.unwrap();
    let create = |title: &str, parent: Option<&str>, body: Option<&str>| Command::CreateTask {
        title: title.into(),
        body: body.map(Into::into),
        parent_id: parent.map(Into::into),
        session_id: Some(origin.into()),
        status: None,
        priority: None,
        due: None,
        upstream: (title == "Fix the cache").then(|| TaskUpstream { url: "https://linear.app/x/issue/LIN-487".into(), label: Some("LIN-487".into()) }),
        deps: Vec::new(),
        props: Default::default(),
    };
    let id = |r: CommandResult| match r {
        CommandResult::Task { task } => task.id,
        _ => panic!(),
    };
    let topic = id(h.execute(create("Cache topic", None, None)).await.unwrap());
    let task = id(h.execute(create("Fix the cache", Some(&topic), Some("The cache drops entries."))).await.unwrap());
    h.execute(create("Sibling work", Some(&topic), None)).await.unwrap();
    let file = AttachmentInput::Data { name: "trace.log".into(), mime: "text/plain".into(), data: b64(b"trace") };
    h.execute(Command::AddTaskAssets { id: task.clone(), files: vec![file] }).await.unwrap();
    task
}

async fn start_from(h: &Harness, folder: &str, task: harness_core::api::TaskStart) -> String {
    let cmd = Command::CreateSession {
        folder: folder.into(),
        agent_id: "fake".into(),
        frontend_id: "inspector".into(),
        title: None,
        branch: None,
        worktree: false,
        new_branch: None,
        pr: None,
        mcp_servers: vec![],
        task: Some(task),
        account_id: None,
    };
    let CommandResult::SessionCreated { session_id } = h.execute(cmd).await.unwrap() else { panic!() };
    session_id
}

async fn first_reply(h: &Harness, sid: &str) -> String {
    turn(h, sid, None, "echo-prompt show-context go").await;
    texts(h, sid).concat()
}

#[tokio::test(flavor = "multi_thread")]
async fn session_from_a_task_is_linked_and_seeded_with_the_chosen_parts() {
    use harness_core::api::{TaskActivityKind, TaskContextParts, TaskStart, TaskStatus};
    let (h, origin, dir) = setup().await;
    let folder = dir.path().display().to_string();
    let task = task_fixture(&h, &origin).await;
    let seen = Arc::new(Mutex::new(Vec::new()));
    let s = seen.clone();
    h.subscribe_app(Box::new(move |e: &harness_core::api::AppEvent| {
        s.lock().unwrap().push(serde_json::to_value(e).unwrap());
        true
    }));

    let include = TaskContextParts { summary: true, body_and_assets: true, ..Default::default() };
    let sid = start_from(&h, &folder, TaskStart { id: task.clone(), include, set_status: Some(TaskStatus::InProgress) }).await;
    let CommandResult::Task { task: t } = h.execute(Command::ReadTask { id: task.clone() }).await.unwrap() else { panic!() };
    assert_eq!(t.status, TaskStatus::InProgress);
    assert_eq!(t.sessions.iter().map(|l| l.session_id.as_str()).collect::<Vec<_>>(), vec![sid.as_str()]);
    assert!(t.activity.iter().any(|a| a.kind == TaskActivityKind::SessionStarted { session_id: sid.clone() }));
    let linked = |sid: &str| {
        seen.lock().unwrap().iter().rev().find(|e| e["type"] == "TasksChanged" && e["ids"] == serde_json::json!([task])).map(|e| {
            let t = &e["tasks"][0];
            assert_eq!(t["id"], serde_json::json!(task));
            (t["status"].clone(), t["sessions"].as_array().unwrap().iter().any(|l| l["session_id"] == sid))
        })
    };
    assert_eq!(linked(&sid), Some((serde_json::json!("in_progress"), true)), "the event has the linked summary");

    let reply = first_reply(&h, &sid).await;
    assert!(reply.contains(&format!("Task {task}: Fix the cache")), "{reply}");
    assert!(reply.contains("Status: in_progress") && reply.contains("LIN-487"), "{reply}");
    assert!(reply.contains("The cache drops entries.") && reply.contains("trace.log"), "{reply}");
    assert!(reply.contains(&format!("Started from task {task} \"Fix the cache\"")), "facts line: {reply}");
    for left_out in ["Cache topic", "Sibling work", "keep the old API", "plan the cache work"] {
        assert!(!reply.contains(left_out), "{left_out} was not chosen: {reply}");
    }

    // The other parts, without a status change: the status stays as it is.
    let include = TaskContextParts { parent_and_siblings: true, origin_note: true, origin_transcript: true, ..Default::default() };
    let sid2 = start_from(&h, &folder, TaskStart { id: task.clone(), include, set_status: None }).await;
    let reply = first_reply(&h, &sid2).await;
    for part in ["Cache topic", "Sibling work", "Note: keep the old API", "User: plan the cache work"] {
        assert!(reply.contains(part), "{part}: {reply}");
    }
    assert!(!reply.contains("The cache drops entries.") && !reply.contains("Status: in_progress"), "{reply}");
    let CommandResult::Task { task: t } = h.execute(Command::ReadTask { id: task.clone() }).await.unwrap() else { panic!() };
    assert_eq!((t.status, t.sessions.len()), (TaskStatus::InProgress, 2));

    // No parts: no seed, but the link and the facts line.
    let sid3 = start_from(&h, &folder, TaskStart { id: task.clone(), include: TaskContextParts::default(), set_status: None }).await;
    let reply = first_reply(&h, &sid3).await;
    assert!(!reply.contains("seeded") && reply.contains(&format!("Started from task {task}")), "{reply}");

    // Deleting a Session unlinks it: the event has the summary without it.
    h.execute(Command::DeleteSession { session_id: sid3.clone(), force: true }).await.unwrap();
    assert_eq!(linked(&sid3), Some((serde_json::json!("in_progress"), false)));
}

#[tokio::test(flavor = "multi_thread")]
async fn session_from_an_unknown_task_is_not_created() {
    use harness_core::api::{TaskContextParts, TaskStart};
    let (h, _origin, dir) = setup().await;
    let before = h.execute(Command::ListSessions).await.unwrap();
    let cmd = Command::CreateSession {
        folder: dir.path().display().to_string(),
        agent_id: "fake".into(),
        frontend_id: "inspector".into(),
        title: None,
        branch: None,
        worktree: false,
        new_branch: None,
        pr: None,
        mcp_servers: vec![],
        task: Some(TaskStart { id: "t99".into(), include: TaskContextParts::default(), set_status: None }),
        account_id: None,
    };
    assert!(h.execute(cmd).await.is_err());
    assert_eq!(serde_json::to_value(h.execute(Command::ListSessions).await.unwrap()).unwrap(), serde_json::to_value(before).unwrap());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failed_task_link_still_creates_the_session_and_tells_the_windows() {
    use harness_core::api::{TaskContextParts, TaskStart};
    use std::os::unix::fs::PermissionsExt;
    let (h, origin, dir) = setup().await;
    let task = task_fixture(&h, &origin).await;
    let seen = Arc::new(Mutex::new(Vec::new()));
    let s = seen.clone();
    h.subscribe_app(Box::new(move |e: &harness_core::api::AppEvent| {
        s.lock().unwrap().push(serde_json::to_value(e).unwrap());
        true
    }));
    // The task passes the check up front, but writing the link fails.
    let task_dir = dir.path().join("data").join("tasks").join(&task);
    std::fs::set_permissions(&task_dir, std::fs::Permissions::from_mode(0o555)).unwrap();
    let start = TaskStart { id: task.clone(), include: TaskContextParts { summary: true, ..Default::default() }, set_status: None };
    let sid = start_from(&h, &dir.path().display().to_string(), start).await;
    std::fs::set_permissions(&task_dir, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert!(summary(&h, &sid).await.is_some(), "the Session is created");
    let CommandResult::Task { task: t } = h.execute(Command::ReadTask { id: task.clone() }).await.unwrap() else { panic!() };
    assert!(t.sessions.is_empty(), "not linked");
    assert!(seen.lock().unwrap().iter().any(|e| e["type"] == "SessionsChanged"), "{:?}", seen.lock().unwrap());
}

#[tokio::test(flavor = "multi_thread")]
async fn transcript_size_counts_the_main_thread() {
    let (h, sid, _dir) = setup().await;
    turn(&h, &sid, None, "one").await;
    let CommandResult::TranscriptSize { size, chars } = h.execute(Command::ReadTranscriptSize { session_id: sid }).await.unwrap() else { panic!() };
    assert_eq!((size.kept_turns, size.total_turns), (1, 1));
    assert!(chars > 0);
}

/// An anchor on the Event at `seq` of the Main Thread.
fn anchor_at(h: &Harness, sid: &str, seq: u64) -> TextAnchor {
    TextAnchor { thread_id: main_thread(h, sid), seq, quote: "on it".into(), prefix: "Working ".into(), suffix: ".".into() }
}

/// The seq of the Main Thread's first own agent message chunk.
fn first_main_chunk(h: &Harness, sid: &str) -> u64 {
    let main = main_thread(h, sid);
    events(h, sid)
        .into_iter()
        .find(|e| e.thread_id.as_deref() == Some(&main) && matches!(&e.kind, EventKind::AgentMessageChunk { parent_tool_call_id: None, .. }))
        .unwrap()
        .seq
}

fn main_events(h: &Harness, sid: &str) -> Vec<String> {
    let main = main_thread(h, sid);
    events(h, sid).into_iter().filter(|e| e.thread_id.as_deref() == Some(&main)).map(|e| serde_json::to_string(&e).unwrap()).collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn inline_thread_forks_and_logs_its_anchor() {
    let (h, sid, _dir) = setup_with(&["--fork"], Duration::from_secs(900)).await;
    turn(&h, &sid, None, "main one").await;
    let anchor = anchor_at(&h, &sid, first_main_chunk(&h, &sid));
    let main_before = main_events(&h, &sid);
    let (side, forked) = start_side_in(&h, &sid, None, ThreadStart::Fork, None, Some(anchor.clone())).await;
    assert!(forked);
    assert_eq!(ask_in(&h, &sid, &side, "history").await, "history: main one");
    assert!(matches!(&thread_kinds(&h, &sid, &side)[0], EventKind::ThreadStarted { anchor: Some(a), forked_from: Some(_), .. } if *a == anchor));
    assert_eq!(thread_boundaries(&h, &sid, &side), vec![Boundary::Forked]);
    assert_eq!(main_events(&h, &sid), main_before, "the Main Thread log is not changed");
}

#[tokio::test(flavor = "multi_thread")]
async fn inline_thread_without_fork_support_is_seeded_and_keeps_its_anchor() {
    let (h, sid, _dir) = setup().await;
    turn(&h, &sid, None, "main").await;
    let anchor = anchor_at(&h, &sid, first_main_chunk(&h, &sid));
    let (side, _) = start_side_in(&h, &sid, None, ThreadStart::Fork, None, Some(anchor.clone())).await;
    assert!(ask_in(&h, &sid, &side, "side").await.starts_with("seeded"));
    assert_eq!(thread_boundaries(&h, &sid, &side), vec![Boundary::Initial]);
    assert!(matches!(&thread_kinds(&h, &sid, &side)[0], EventKind::ThreadStarted { anchor: Some(a), .. } if *a == anchor));
}

#[tokio::test(flavor = "multi_thread")]
async fn inline_thread_anchor_is_refused_unless_it_is_a_finished_main_message() {
    let (h, sid, _dir) = setup_with(&["--fork"], Duration::from_secs(900)).await;
    turn(&h, &sid, None, "main").await;
    let done = first_main_chunk(&h, &sid);
    let start = |source: ThreadStart, anchor: TextAnchor| {
        h.execute(Command::StartSideThread { session_id: sid.clone(), seed: None, source, mode: None, anchor: Some(anchor) })
    };
    let count = || events(&h, &sid).len();
    let before = count();

    // `Fresh` with an anchor.
    assert!(start(ThreadStart::Fresh, anchor_at(&h, &sid, done)).await.is_err());
    // Not an agent message chunk (the Turn's start).
    assert!(start(ThreadStart::Fork, anchor_at(&h, &sid, done - 1)).await.is_err());
    // A seq past the log.
    assert!(start(ThreadStart::Fork, anchor_at(&h, &sid, 10_000)).await.is_err());
    // Not the Main Thread.
    assert!(start(ThreadStart::Fork, TextAnchor { thread_id: "other".into(), ..anchor_at(&h, &sid, done) }).await.is_err());
    assert_eq!(count(), before, "nothing logged");

    // A message of the running Turn is not finished.
    let (_all, mut rx) = collect(&h, &sid);
    h.execute(Command::Prompt {
        session_id: sid.clone(),
        thread_id: None,
        text: "needs permission".into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    })
    .await
    .unwrap();
    let e = until(&mut rx, |k| matches!(k, EventKind::PermissionRequested { .. })).await;
    let EventKind::PermissionRequested { request_id, .. } = e.kind else { unreachable!() };
    let running = events(&h, &sid).into_iter().rev().find(|e| matches!(e.kind, EventKind::AgentMessageChunk { .. })).unwrap().seq;
    assert!(running > done);
    assert!(start(ThreadStart::Fork, anchor_at(&h, &sid, running)).await.is_err());
    h.execute(Command::ResolvePermission { session_id: sid.clone(), request_id, option_id: Some("allow".into()), global: false }).await.unwrap();
    until(&mut rx, |k| matches!(k, EventKind::TurnEnded { .. })).await;
    // Once the Turn ended it can be anchored.
    assert!(start(ThreadStart::Fork, anchor_at(&h, &sid, running)).await.is_ok());
}

#[tokio::test(flavor = "multi_thread")]
async fn side_threads_resolve_and_reopen() {
    let (h, sid, _dir) = setup().await;
    turn(&h, &sid, None, "main").await;
    let (side, _) = start_side(&h, &sid, None, ThreadStart::Fork).await;
    let resolve = |thread: &str, resolved: bool| h.execute(Command::ResolveSideThread { session_id: sid.clone(), thread_id: thread.into(), resolved });
    let states = || {
        thread_kinds(&h, &sid, &side)
            .into_iter()
            .filter_map(|k| match k {
                EventKind::SideThreadResolved { resolved } => Some(resolved),
                _ => None,
            })
            .collect::<Vec<_>>()
    };
    resolve(&side, false).await.unwrap();
    assert_eq!(states(), Vec::<bool>::new(), "already open: nothing logged");
    resolve(&side, true).await.unwrap();
    resolve(&side, true).await.unwrap();
    assert_eq!(states(), vec![true], "a repeated resolve does nothing");
    resolve(&side, false).await.unwrap();
    assert_eq!(states(), vec![true, false]);

    let main = main_thread(&h, &sid);
    let main_before = main_events(&h, &sid);
    assert!(resolve(&main, true).await.is_err(), "the Main Thread cannot be resolved");
    assert!(resolve("unknown", true).await.is_err());
    assert_eq!(main_events(&h, &sid), main_before);
}
