//! Headless smoke test: `cargo run -p harness-core --example smoke -- <agent_id> <folder> "<prompt>"`.
//! Continue an earlier run (restart check) with `SMOKE_DATA=<data dir> SMOKE_SESSION=<id>`.
//! `SMOKE_FRONTEND=chat` uses the chat Frontend (its Frontend Tools reach the Agent).
//! `SMOKE_INSTALL=1` first installs `<agent_id>` from the ACP Registry (e.g. `claude-acp`).
//! `SMOKE_SIDE="<question>"` then opens a Side Thread (fork if the Agent can) and asks it.
#![allow(clippy::unwrap_used, reason = "tests fail loudly")]

use harness_core::api::{Command, CommandResult, Event, EventKind};
use std::time::Duration;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let mut args = std::env::args().skip(1);
    let agent_id = args.next().unwrap_or_else(|| "codex".into());
    let folder = args.next().expect("folder");
    let prompt = args.next().unwrap_or_else(|| "Say hi in five words.".into());
    let data = std::env::var("SMOKE_DATA").map(Into::into).unwrap_or_else(|_| tempfile_dir());
    let h = harness_core::Harness::new(data.clone())?;
    // Inspector and chat (with its Frontend Tools, used when `SMOKE_FRONTEND=chat`).
    for manifest in harness_core::host::builtin_frontends() {
        h.register_frontend(manifest);
    }
    let frontend_id = std::env::var("SMOKE_FRONTEND").unwrap_or_else(|_| "inspector".into());
    if std::env::var("SMOKE_INSTALL").is_ok() {
        let t = std::time::Instant::now();
        let r = h.execute(Command::InstallAgent { registry_id: agent_id.clone(), allow_unverified: false }).await.map_err(anyhow::Error::msg)?;
        println!("installed in {:?}: {r:?}", t.elapsed());
    }
    let session_id = match std::env::var("SMOKE_SESSION") {
        Ok(id) => id,
        Err(_) => {
            let CommandResult::SessionCreated { session_id } = h
                .execute(Command::CreateSession {
                    folder,
                    agent_id,
                    frontend_id: frontend_id.clone(),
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
                .map_err(anyhow::Error::msg)?
            else {
                unreachable!()
            };
            session_id
        }
    };
    // Only print what this run adds.
    let from_seq = h.session_events(&session_id).map_err(anyhow::Error::msg)?.len() as u64;
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Event>();
    h.subscribe_session(&session_id, from_seq, Box::new(move |e: &Event| tx.send(e.clone()).is_ok())).map_err(anyhow::Error::msg)?;
    h.execute(Command::Prompt {
        session_id: session_id.clone(),
        thread_id: None,
        text: prompt,
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    })
    .await
    .map_err(anyhow::Error::msg)?;
    loop {
        let Ok(Some(e)) = tokio::time::timeout(Duration::from_secs(180), rx.recv()).await else { break };
        let line = serde_json::to_string(&e.kind)?;
        println!("{:>3} {}", e.seq, &line[..line.len().min(160)]);
        if let EventKind::PermissionRequested { request_id, options, .. } = &e.kind {
            let opt = options.iter().find(|o| o.kind.starts_with("allow")).map(|o| o.option_id.clone());
            // Already answered by the Policy when this fails.
            let _ =
                h.execute(Command::ResolvePermission { session_id: session_id.clone(), request_id: request_id.clone(), option_id: opt, global: false }).await;
        }
        if matches!(e.kind, EventKind::TurnEnded { .. }) {
            break;
        }
    }
    if let Ok(question) = std::env::var("SMOKE_SIDE") {
        let CommandResult::ThreadStarted { thread_id, forked } = h
            .execute(Command::StartSideThread { session_id: session_id.clone(), seed: None, source: Default::default(), mode: None, anchor: None })
            .await
            .map_err(anyhow::Error::msg)?
        else {
            unreachable!()
        };
        println!("side thread {thread_id} (fork tried: {forked})");
        h.execute(Command::Prompt {
            session_id: session_id.clone(),
            thread_id: Some(thread_id.clone()),
            text: question,
            attachments: vec![],
            comment_ids: vec![],
            voice_recording_ids: vec![],
            voice_excluded: vec![],
        })
        .await
        .map_err(anyhow::Error::msg)?;
        loop {
            let Ok(Some(e)) = tokio::time::timeout(Duration::from_secs(180), rx.recv()).await else { break };
            let side = e.thread_id.as_ref() == Some(&thread_id);
            let line = serde_json::to_string(&e.kind)?;
            println!("{:>3} {} {}", e.seq, if side { "side" } else { "main" }, &line[..line.len().min(160)]);
            if let EventKind::PermissionRequested { request_id, .. } = &e.kind {
                let _ = h
                    .execute(Command::ResolvePermission { session_id: session_id.clone(), request_id: request_id.clone(), option_id: None, global: false })
                    .await;
            }
            if side && matches!(e.kind, EventKind::TurnEnded { .. }) {
                break;
            }
        }
    }
    h.shutdown().await;
    println!("SMOKE_DATA={} SMOKE_SESSION={session_id}", data.display());
    Ok(())
}

fn tempfile_dir() -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("harness-smoke-{}", std::process::id()));
    std::fs::create_dir_all(&d).unwrap();
    d
}
