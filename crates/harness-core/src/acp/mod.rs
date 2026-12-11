//! ACP client side: one Agent process per Session (shared by its Threads), normalized into the
//! Session Log. See docs/spikes/acp-client.md for the crate's behaviour.

#[cfg(test)]
mod degraded_tests;
mod jobs;
mod normalize;
mod permission;
mod process;
mod restore;

use std::sync::Arc;

use agent_client_protocol::schema::v1 as acp;
use serde_json::Value;

use crate::api::{AttachmentInput, EventKind, ThreadId};
use crate::session::Session;

pub use jobs::JobWatchers;
pub use permission::{FRONTEND_TOOL_KIND, OUTSIDE_FILE_KIND, authorize, authorize_at};
pub use process::{AgentSlot, TerminalAuth};
pub(crate) use restore::set_initial_config;
pub use restore::{continue_with_summary, set_config_option, set_mode, warm_up};

#[cfg(test)]
pub(crate) use normalize::normalize;
use process::ensure_conn;
pub(crate) use process::{Launch, LaunchStamp, launch, user_launch, with_tail};
use restore::{ensure_agent_session, follow_main_config};

/// Why a Thread's Agent Session is not available; see `ThreadReadOnly`.
const NOT_RESTORED: &str = "The Agent could not reopen its earlier session.";

/// What `prompt` started: the Turn and the `seq` of its `TurnStarted` in the Session Log.
#[derive(Debug, Clone)]
pub struct TurnStart {
    pub thread_id: ThreadId,
    pub turn_id: String,
    pub seq: u64,
}

/// The Voice Recordings a prompt carries (ADR 0047): `TurnStarted.voice` and `voice_timelines`.
#[derive(Debug, Clone, Default)]
pub struct TurnVoice {
    pub ids: Vec<String>,
    pub timelines: Vec<crate::api::VoiceTurnTimeline>,
}

/// Starts a Turn: ensures the Agent process and the Thread's Agent Session, then sends the prompt
/// in the background. Returns once the Turn has started. Attachments are checked first: a rejected
/// one fails the prompt before any Turn is logged. `voice`: the Voice Recordings it carries.
pub async fn prompt(
    session: Arc<Session>,
    thread: ThreadId,
    text: String,
    attachments: Vec<AttachmentInput>,
    origin: Option<crate::api::PromptOrigin>,
    voice: TurnVoice,
) -> anyhow::Result<TurnStart> {
    let meta = session.meta();
    if meta.archived {
        return Err(crate::error::conflict("this Session is archived; unarchive it first"));
    }
    // Before the workspace snapshot below, which can take long.
    let closing = || session.shared().closing.load(std::sync::atomic::Ordering::SeqCst);
    if closing() {
        return Err(crate::error::unavailable("the Harness is shutting down"));
    }
    let folder = std::path::PathBuf::from(&meta.folder);
    let tracked = meta.workspace.repo_root.is_some();
    // Held until the Turn counts (or the prompt fails): starting or resuming the Agent is not idle.
    let slot = session.agent_slot();
    let preparing = slot.preparing();
    let before = if tracked { crate::git::snapshot(&folder).await.ok() } else { None };
    let conn = ensure_conn(&session).await?;
    let acp_session = match ensure_agent_session(&session, &conn, &thread).await {
        Err(e) if is_auth_required(&e) => {
            report_auth_required(&session, Some(&thread), &e.to_string());
            return Err(crate::error::auth_required("The Agent needs you to sign in first."));
        }
        r => r?,
    };
    let Some(acp_session) = acp_session else {
        return Err(crate::error::agent_unavailable(format!("{NOT_RESTORED} Try again, or continue from a transcript.")));
    };
    if thread != meta.main_thread_id {
        follow_main_config(&session, &conn, &thread, &acp_session).await;
    }
    let caps = &conn.init.agent_capabilities.prompt_capabilities;
    let attachments = crate::attachments::resolve(session.dir(), &folder, &meta.agent.name, caps, attachments)?;
    crate::attachments::store(&attachments)?;
    let (seed, full_context, fork_note) =
        session.update_meta(|m| (m.seeds.remove(&thread), m.context_pending.remove(&thread), m.fork_note_pending.remove(&thread)))?;
    let context = if full_context {
        Some(crate::harness_context::build(&session, &thread))
    } else {
        fork_note.then(|| crate::harness_context::fork_note(&session, &thread))
    };
    let errors = crate::harness_context::frontend_errors(&session, &thread).unwrap_or_default();
    let from = origin.as_ref().map(|o| crate::harness_context::origin_note(&session.shared().prompts_dir, o));
    let context = [context, errors, from].into_iter().flatten().reduce(|a, b| format!("{a}\n\n{b}"));
    let turn_id = uuid::Uuid::now_v7().to_string();
    let logged = session.log().append(
        Some(thread.clone()),
        EventKind::TurnStarted {
            turn_id: turn_id.clone(),
            text: text.clone(),
            attachments: attachments.iter().map(|a| a.attachment.clone()).collect(),
            context: context.clone(),
            origin,
            voice: voice.ids,
            voice_timelines: voice.timelines,
        },
    )?;
    let started = TurnStart { thread_id: thread.clone(), turn_id: turn_id.clone(), seq: logged.seq };
    slot.update(&session, |s| {
        *s.turns.entry(thread.clone()).or_default() += 1;
        s.unlogged += 1;
    });
    drop(preparing);
    tokio::spawn(async move {
        let mut blocks = Vec::new();
        if let Some(context) = context {
            blocks.push(acp::ContentBlock::Text(acp::TextContent::new(context)));
        }
        if let Some(seed) = seed {
            blocks.push(acp::ContentBlock::Text(acp::TextContent::new(format!("<context>\n{seed}\n</context>"))));
        }
        if !text.is_empty() || attachments.is_empty() {
            blocks.push(acp::ContentBlock::Text(acp::TextContent::new(text)));
        }
        blocks.extend(attachments.into_iter().map(|a| a.block));
        let request = acp::PromptRequest::new(acp_session, blocks);
        let stop_reason = match conn.cx.send_request(request).block_task().await {
            Ok(r) => enum_str(&r.stop_reason),
            Err(e) if e.code == agent_client_protocol::ErrorCode::AuthRequired => {
                report_auth_required(&session, Some(&thread), &e.message);
                "auth_required".to_owned()
            }
            // A Cancel the Agent did not answer: its process was stopped, which is what ended the Turn.
            // Also a Turn whose connection was taken just before the Harness began to shut down.
            Err(_) if session.agent_slot().cancelling(&thread) || session.shared().closing.load(std::sync::atomic::Ordering::SeqCst) => "cancelled".to_owned(),
            Err(e) => {
                let message = if agent_client_protocol::is_incoming_transport_closed(&e) {
                    "The Agent process ended during this Turn. Your next message restarts it.".to_owned()
                } else {
                    e.to_string()
                };
                session.log().append_or_report(Some(thread.clone()), EventKind::Error { message });
                "error".to_owned()
            }
        };
        // Not while shutting down: `TurnEnded` must reach the log within the grace.
        if let Some(from_tree) = before
            && !session.shared().closing.load(std::sync::atomic::Ordering::SeqCst)
            && let Ok(to_tree) = crate::git::snapshot(&folder).await
            && to_tree != from_tree
            && let Ok(diff) = crate::git::diff(&folder, &from_tree, &to_tree).await
        {
            session
                .log()
                .append_or_report(Some(thread.clone()), EventKind::WorkspaceChanged { turn_id: turn_id.clone(), from_tree, to_tree, files: diff.files });
        }
        // The Turn stops counting before `TurnEnded` is logged, so a View that sees the end never
        // reads the Session as still working.
        session.agent_slot().update(&session, |s| {
            if let Some(n) = s.turns.get_mut(&thread) {
                *n = n.saturating_sub(1);
            }
            if s.turns.get(&thread).is_none_or(|n| *n == 0) {
                s.cancelling.remove(&thread);
            }
            if s.turns.values().all(|n| *n == 0) {
                s.tool_calls.clear();
                s.tool_sent.clear();
            }
        });
        session.log().append_or_report(Some(thread.clone()), EventKind::TurnEnded { turn_id, stop_reason: stop_reason.clone() });
        // Shutdown waits for this count: it drops once `TurnEnded` is logged, or failed to be.
        {
            let mut s = session.agent_slot().state.lock();
            s.unlogged = s.unlogged.saturating_sub(1);
        }
        let meta = session.meta();
        let seen_anyway = stop_reason == "cancelled";
        let main = session.is_main(Some(&thread));
        session.shared().app_events.emit(crate::api::AppEvent::TurnFinished {
            session_id: meta.id,
            thread_id: thread.clone(),
            title: meta.title,
            stop_reason,
            main,
        });
        // After `TurnFinished`: watchers of a Turn's end (`session_wait`) see it first. A stopped
        // Turn was the user's doing: nothing new to see.
        if !seen_anyway
            && main
            && let Err(e) = session.set_unseen(true)
        {
            tracing::warn!("marking a Session unseen: {e:#}");
        }
        session.sync_log().await;
    });
    Ok(started)
}

fn is_auth_required(e: &anyhow::Error) -> bool {
    e.downcast_ref::<agent_client_protocol::Error>().is_some_and(|e| e.code == agent_client_protocol::ErrorCode::AuthRequired)
}

fn report_auth_required(session: &Arc<Session>, thread: Option<&ThreadId>, message: &str) {
    let methods = session
        .agent_slot()
        .state
        .lock()
        .auth_methods
        .iter()
        .map(|m| crate::api::AuthMethodInfo {
            id: m.get("id").and_then(Value::as_str).unwrap_or_default().to_owned(),
            name: m.get("name").and_then(Value::as_str).unwrap_or_default().to_owned(),
            description: m.get("description").and_then(Value::as_str).map(str::to_owned),
            kind: m.get("type").and_then(Value::as_str).unwrap_or("agent").to_owned(),
        })
        .collect();
    let agent_name = Some(session.meta().agent.name).filter(|n| !n.is_empty());
    // One card per Thread until answered: every failed start of the Agent lands here.
    session.log().append_auth_required(thread.cloned(), EventKind::AuthRequired { methods, message: message.to_owned(), agent_name });
    session.note_auth(crate::api::AccountAuth::NeedsSignIn);
    session.sync_log_detached();
}

fn thread_of(session: &Session, acp_session: &acp::SessionId) -> Option<ThreadId> {
    let meta = session.meta();
    meta.agent_sessions.iter().find(|(_, id)| id.as_str() == acp_session.to_string()).map(|(t, _)| t.clone())
}

fn enum_str<T: serde::Serialize>(v: &T) -> String {
    match serde_json::to_value(v) {
        Ok(Value::String(s)) => s,
        Ok(other) => other.to_string(),
        Err(_) => String::new(),
    }
}
