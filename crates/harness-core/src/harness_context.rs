//! `<harness_context>`: what the Agent should know about the Harness hosting it. Sent as a text
//! block before the user's text on the first prompt of each Agent Session, the way agent apps send
//! their own instruction files. The texts are plain files: `prompts/harness.md` (built in) and the
//! Frontend's `instructions.md` (in its manifest). `<data dir>/prompts/harness.md` and
//! `<data dir>/prompts/<frontend id>.md` override them without a rebuild. The notes without
//! Session values (`side-thread-fresh.md`, `sub-session-news.md`) are overridable the same way. The user's Custom
//! Instructions (`instructions.rs`) follow the Frontend's part.

use std::path::Path;

use crate::api::ThreadId;
use crate::session::Session;

const HARNESS: &str = include_str!("../prompts/harness.md");
const APPS: &str = include_str!("../prompts/apps.md");
const SIDE_THREAD_FRESH: &str = include_str!("../prompts/side-thread-fresh.md");
const SUB_SESSION_NEWS: &str = include_str!("../prompts/sub-session-news.md");

/// The App build guide (`prompts/apps.md`, or `<data dir>/prompts/apps.md`), added to the `app_create` result.
pub fn apps_guide(prompts_dir: &Path) -> String {
    read(prompts_dir, "apps").unwrap_or_else(|| APPS.trim().to_owned())
}

/// The full block for a new Agent Session of `thread` (plus the Side Thread note, if it is one).
pub fn build(session: &Session, thread: &ThreadId) -> String {
    let dir = &session.shared().prompts_dir;
    let frontend = session.frontend();
    let mut parts = vec![read(dir, "harness").unwrap_or_else(|| HARNESS.trim().to_owned())];
    if let Some(f) = &frontend
        && let Some(text) = read(dir, &f.id).or_else(|| f.instructions.clone())
    {
        parts.push(format!("## Frontend: {}\n\n{text}", f.name));
    }
    let (own, folder) = instructions(session);
    parts.extend(own);
    parts.push(facts(session, folder.as_deref()));
    parts.extend(side_note(session, thread, false));
    format!("<harness_context>\n{}\n</harness_context>", parts.join("\n\n"))
}

/// What a forked Side Thread's Agent is told: it already has the Main Thread's full block.
pub fn fork_note(session: &Session, thread: &ThreadId) -> String {
    let note = side_note(session, thread, true).unwrap_or_default();
    format!("<harness_context>\n{note}\n</harness_context>")
}

/// Errors the UI reported for Frontend Tool items of `thread` since its last Turn started
/// (`FrontendError`, still current), as a short block for the next prompt.
pub fn frontend_errors(session: &Session, thread: &ThreadId) -> anyhow::Result<Option<String>> {
    let since = session.log().thread_turn_started(thread)?.unwrap_or(0);
    let lines: Vec<String> = session
        .frontend_errors()?
        .into_iter()
        .filter(|e| e.thread == *thread && e.seq > since)
        .take(10)
        .map(|e| format!("- {} `{}`: {}", e.tool, e.item, e.message))
        .collect();
    if lines.is_empty() {
        return Ok(None);
    }
    Ok(Some(format!(
        "<harness_context>\n## Frontend errors\n\nThe user's UI reported errors in items you made (`harness_info` lists them while they last; a new call with the same id clears them):\n{}\n</harness_context>",
        lines.join("\n")
    )))
}

/// Where a Side Thread comes from and what it may do; `None` for the Main Thread.
fn side_note(session: &Session, thread: &ThreadId, forked: bool) -> Option<String> {
    let meta = session.meta();
    let origin = meta.origins.get(thread)?;
    if origin.source == crate::api::ThreadStart::Fresh {
        return Some(fresh_side_note(&session.shared().prompts_dir));
    }
    let turn = origin.point.turn;
    let start = if forked {
        format!("You are in a Side Thread, forked from the Main Thread after its Turn {turn}. Everything above is the Main Thread's conversation up to then.")
    } else {
        format!("You are in a Side Thread, a detour from the Main Thread. The Main Thread's transcript up to its Turn {turn} may be given as context.")
    };
    Some(format!(
        "## Side Thread\n\n{start} What you say here does not enter the Main Thread. `transcript_read` and the other transcript tools read the Main Thread, including its later Turns."
    ))
}

fn fresh_side_note(prompts_dir: &Path) -> String {
    read(prompts_dir, "side-thread-fresh").unwrap_or_else(|| SIDE_THREAD_FRESH.trim().to_owned())
}

/// The note before a prompt that another Session's Agent sent (a parent prompting its Sub Session).
pub fn origin_note(prompts_dir: &Path, origin: &crate::api::PromptOrigin) -> String {
    let from = match origin.kind {
        crate::api::PromptOriginKind::Parent => format!("This message comes from the agent of Session \"{}\", not from the user.", origin.title),
        crate::api::PromptOriginKind::SubSession => read(prompts_dir, "sub-session-news").unwrap_or_else(|| SUB_SESSION_NEWS.trim().to_owned()),
    };
    format!("<harness_context>\n{from}\n</harness_context>")
}

/// The user's Custom Instructions: Global, then the repository's (or folder's), with that one's
/// key folder when it was sent. The headings differ in shape, so a folder named like Global stays apart.
fn instructions(session: &Session) -> (Vec<String>, Option<std::path::PathBuf>) {
    use crate::api::InstructionsScope;
    let store = &session.shared().instructions;
    let mut parts = vec![];
    if let Some(text) = store.get(&InstructionsScope::Global) {
        parts.push(format!("## Your instructions for all Sessions\n\n{text}"));
    }
    let mut sent = None;
    if let Some(folder) = store.folder_of(&session.meta())
        && let Some(text) = store.get(&InstructionsScope::Repo { path: folder.display().to_string() })
    {
        parts.push(format!("## Your instructions ({})\n\n{text}", crate::instructions::folder_name(&folder)));
        sent = Some(folder);
    }
    (parts, sent)
}

fn read(dir: &Path, name: &str) -> Option<String> {
    let text = std::fs::read_to_string(dir.join(format!("{name}.md"))).ok()?;
    Some(text.trim().to_owned()).filter(|t| !t.is_empty())
}

/// Facts about this Session at the start of the Agent Session. `instructions`: the folder the
/// repository's Custom Instructions belong to (the main checkout), when they were sent.
fn facts(session: &Session, instructions: Option<&Path>) -> String {
    let meta = session.meta();
    let mut lines = vec!["## This Session".to_owned(), format!("- Workspace folder: {}", meta.folder)];
    match (&meta.workspace.repo_root, &meta.workspace.worktree) {
        (_, Some(wt)) => {
            lines.push(format!("- Repository: {}", wt.repo_root.display()));
            lines.push(format!("- Worktree: yes, branch `{}`, cut from `{}`", wt.branch, wt.base));
        }
        (Some(root), None) => {
            lines.push(format!("- Repository: {}", root.display()));
            lines.push("- Worktree: no, you work in the user's own checkout".to_owned());
        }
        (None, None) => lines.push("- Not a git repository".to_owned()),
    }
    if let Some(folder) = instructions {
        lines.push(format!("- Instructions folder: {}", folder.display()));
    }
    if meta.quick {
        lines.push("- Quick Session: the folder is empty scratch space".to_owned());
    }
    if let Some(parent) = &meta.parent {
        let title = session.shared().host().ok().and_then(|h| h.session_title(&parent.session_id)).unwrap_or_else(|| parent.session_id.clone());
        lines.push(format!(
            "- Sub Session: the agent of Session \"{title}\" started it. Prompts with a note that they come from that agent are its instructions; the user can also write here. Your last message of each Turn is returned to that agent, so end with a short, complete answer."
        ));
    }
    for task in session.shared().tasks.started_from(&meta.id) {
        lines.push(format!("- Started from task {} \"{}\": update its status with task_update", task.id, task.title));
    }
    let artifacts = &session.shared().artifacts;
    for id in session.attached_shared().unwrap_or_default() {
        if let (Ok(m), Ok(dir)) = (artifacts.get(&id), artifacts.folder(&id)) {
            lines.push(format!(
                "- Attached Shared Artifact: \"{}\" (`{id}`, {}), file {}",
                m.title,
                crate::shared::content_name(m.kind),
                dir.join(crate::shared::content_name(m.kind)).display()
            ));
        }
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::{PromptOrigin, PromptOriginKind};

    fn origin(kind: PromptOriginKind) -> PromptOrigin {
        PromptOrigin { session_id: "s1".into(), title: "Demo".into(), kind, reports: vec![] }
    }

    #[test]
    fn sub_session_news_note_is_unchanged() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(
            origin_note(dir.path(), &origin(PromptOriginKind::SubSession)),
            "<harness_context>\nThis message comes from the Harness, not from the user: news from your Sub Sessions. Tell the user what matters; give a Sub Session more work with session_send if the user's task needs it.\n</harness_context>"
        );
    }

    #[test]
    fn parent_note_is_unchanged() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(
            origin_note(dir.path(), &origin(PromptOriginKind::Parent)),
            "<harness_context>\nThis message comes from the agent of Session \"Demo\", not from the user.\n</harness_context>"
        );
    }

    #[test]
    fn fresh_side_thread_note_is_unchanged() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(
            fresh_side_note(dir.path()),
            "## Side Thread\n\nYou are in a Side Thread that the user started without the Main Thread's conversation, for an independent view. You work in the same Workspace. What you say here does not enter the Main Thread."
        );
    }

    #[test]
    fn notes_can_be_overridden_from_the_data_dir() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("sub-session-news.md"), "Custom news.\n").unwrap();
        std::fs::write(dir.path().join("side-thread-fresh.md"), "Custom side.").unwrap();
        assert_eq!(origin_note(dir.path(), &origin(PromptOriginKind::SubSession)), "<harness_context>\nCustom news.\n</harness_context>");
        assert_eq!(fresh_side_note(dir.path()), "Custom side.");
    }
}
