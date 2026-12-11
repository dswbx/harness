//! Commands: sessions.

use std::path::PathBuf;

use crate::api::*;
use crate::host::Harness;

impl Harness {
    pub(in crate::host) fn cmd_list_sessions(&self) -> anyhow::Result<CommandResult> {
        let mut sessions: Vec<SessionSummary> = self.sessions.read().values().map(|s| s.summary()).collect();
        sessions.sort_by_key(|s| std::cmp::Reverse(s.created_ms));
        self.refresh_pr_states();
        Ok(CommandResult::Sessions { sessions })
    }

    pub(in crate::host) async fn cmd_prompt(
        &self,
        session_id: SessionId,
        thread_id: Option<ThreadId>,
        text: String,
        attachments: Vec<AttachmentInput>,
        comment_ids: Vec<String>,
        (voice_recording_ids, voice_excluded): (Vec<String>, Vec<VoiceExcluded>),
    ) -> anyhow::Result<CommandResult> {
        let session = self.session(&session_id)?;
        // Each Voice Recording's timeline goes with the prompt, without the actions the user left out (ADR 0044).
        let mut attachments = attachments;
        let voice = self.voice_for_prompt(&session, &voice_recording_ids, &voice_excluded)?;
        attachments.extend(voice.attachments);
        let started = session.prompt_with_voice(thread_id, text, attachments, None, voice.turn).await?;
        // The Turn started: the comments and recordings it carries are sent.
        self.voice.mark_sent(&session, &voice.sent, &started);
        session.mark_comments_sent(&comment_ids)?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) fn cmd_add_comment(
        &self,
        session_id: SessionId,
        path: String,
        line: u32,
        side: Option<CommentSide>,
        code: String,
        text: String,
    ) -> anyhow::Result<CommandResult> {
        Ok(CommandResult::Comment { comment: self.session(&session_id)?.add_comment(path, line, side, code, text, StateWriter::User)? })
    }

    pub(in crate::host) fn cmd_edit_comment(&self, session_id: SessionId, id: String, text: String) -> anyhow::Result<CommandResult> {
        self.session(&session_id)?.edit_comment(&id, text)?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) fn cmd_delete_comment(&self, session_id: SessionId, id: String) -> anyhow::Result<CommandResult> {
        self.session(&session_id)?.delete_comment(&id)?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) fn cmd_resolve_comment(&self, session_id: SessionId, id: String) -> anyhow::Result<CommandResult> {
        self.session(&session_id)?.resolve_comment(&id, StateWriter::User, None)?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) fn cmd_read_attachment(&self, session_id: SessionId, path: String) -> anyhow::Result<CommandResult> {
        let (mime, data) = self.session(&session_id)?.read_attachment(&path)?;
        Ok(CommandResult::Attachment { mime, data })
    }

    pub(in crate::host) fn cmd_read_image_file(&self, path: String) -> anyhow::Result<CommandResult> {
        let (mime, data) = crate::attachments::read_image(&path)?;
        Ok(CommandResult::Attachment { mime, data })
    }

    pub(in crate::host) async fn cmd_cancel(&self, session_id: SessionId, thread_id: Option<ThreadId>) -> anyhow::Result<CommandResult> {
        self.session(&session_id)?.cancel(thread_id).await?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) fn cmd_warm_up(&self, session_id: SessionId) -> anyhow::Result<CommandResult> {
        self.session(&session_id)?.warm_up();
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) async fn cmd_continue_with_summary(
        &self,
        session_id: SessionId,
        thread_id: Option<ThreadId>,
        text: Option<String>,
        attachments: Vec<AttachmentInput>,
    ) -> anyhow::Result<CommandResult> {
        self.session(&session_id)?.continue_with_summary(thread_id, text, attachments).await?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) async fn cmd_start_side_thread(
        &self,
        session_id: SessionId,
        seed: Option<String>,
        source: ThreadStart,
        mode: Option<String>,
        anchor: Option<TextAnchor>,
    ) -> anyhow::Result<CommandResult> {
        let session = self.session(&session_id)?;
        let (thread_id, forked) = session.start_side_thread(seed, source, mode, anchor)?;
        if forked {
            // Fork now, so the Side Thread sees the Main Thread as it was when opened.
            let thread = thread_id.clone();
            tokio::spawn(async move {
                if let Err(e) = crate::acp::warm_up(session, thread).await {
                    tracing::debug!("side thread warm-up: {e:#}");
                }
            });
        }
        Ok(CommandResult::ThreadStarted { thread_id, forked })
    }

    pub(in crate::host) fn cmd_resolve_side_thread(&self, session_id: SessionId, thread_id: ThreadId, resolved: bool) -> anyhow::Result<CommandResult> {
        self.session(&session_id)?.resolve_side_thread(&thread_id, resolved)?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) async fn cmd_open_in_editor(&self, session_id: SessionId, path: Option<String>, line: Option<u32>) -> anyhow::Result<CommandResult> {
        let editor = crate::editor::load(&self.data_dir).ok_or_else(|| crate::error::invalid("choose an editor in Settings first"))?;
        let meta = self.session(&session_id)?.meta();
        let folder = PathBuf::from(meta.folder);
        let file = crate::editor::resolve(&folder, path.as_deref(), &crate::editor::homes(), &meta.allowed_files)?;
        let target = crate::editor::target(&editor, &file, line);
        crate::editor::open(&target).await?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) async fn cmd_open_panel_source(&self, session_id: SessionId, name: String) -> anyhow::Result<CommandResult> {
        let editor = crate::editor::load(&self.data_dir).ok_or_else(|| crate::error::invalid("choose an editor in Settings first"))?;
        let dir = self.session(&session_id)?.panels_dir();
        // Checked to be a file inside the Session's `panels/` folder, so `resolve` (which refuses hidden folders) does not apply.
        let file = tokio::task::spawn_blocking(move || crate::panels::existing_path(&dir, &name)).await??;
        let target = crate::editor::target(&editor, &file, None);
        crate::editor::open(&target).await?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) async fn cmd_export_plan(
        &self,
        session_id: SessionId,
        name: String,
        markdown: String,
        open_in_editor: bool,
    ) -> anyhow::Result<CommandResult> {
        let editor = if open_in_editor {
            Some(crate::editor::load(&self.data_dir).ok_or_else(|| crate::error::invalid("choose an editor in Settings first"))?)
        } else {
            None
        };
        let dir = self.session(&session_id)?.dir().to_path_buf();
        let file = tokio::task::spawn_blocking(move || crate::editor::export_plan(&dir, &name, &markdown)).await??;
        if let Some(editor) = editor {
            // The file was just written by Harness inside the Session's data dir, so `resolve` does not apply.
            let target = crate::editor::target(&editor, &file, None);
            crate::editor::open(&target).await?;
        }
        Ok(CommandResult::PlanFile { path: file.to_string_lossy().into_owned() })
    }

    pub(in crate::host) async fn cmd_list_session_files(&self, session_id: SessionId) -> anyhow::Result<CommandResult> {
        let folder = PathBuf::from(self.session(&session_id)?.meta().folder);
        let (files, prefix) = tokio::join!(crate::editor::list_files(&folder), crate::git::folder_prefix(&folder));
        Ok(CommandResult::SessionFiles { files: files?, prefix })
    }

    pub(in crate::host) async fn cmd_read_session_file(
        &self,
        session_id: SessionId,
        path: String,
        start: Option<u32>,
        end: Option<u32>,
    ) -> anyhow::Result<CommandResult> {
        let meta = self.session(&session_id)?.meta();
        let folder = PathBuf::from(meta.folder);
        let allowed = meta.allowed_files;
        let f = tokio::task::spawn_blocking(move || crate::editor::read_lines(&folder, &path, start, end, &crate::editor::homes(), &allowed)).await??;
        Ok(CommandResult::FileLines { path: f.path, start: f.start, lines: f.lines, total: f.total, scope: f.scope })
    }

    /// `ApproveSessionFile` (`allow`) and `RevokeSessionFile`: the Session's allow list of files outside its folder.
    pub(in crate::host) async fn cmd_approve_session_file(&self, session_id: SessionId, path: String, allow: bool) -> anyhow::Result<CommandResult> {
        let session = self.session(&session_id)?;
        let meta = session.meta();
        let folder = PathBuf::from(meta.folder);
        let homes = crate::editor::homes();
        if allow {
            let real = tokio::task::spawn_blocking(move || crate::editor::approvable(&folder, &path, &homes)).await??;
            session.update_meta(|m| {
                if !m.allowed_files.contains(&real) {
                    m.allowed_files.push(real);
                }
            })?;
        } else {
            let allowed = meta.allowed_files;
            let gone = tokio::task::spawn_blocking(move || crate::editor::revoked(&folder, &path, &homes, &allowed)).await?;
            if !gone.is_empty() {
                session.update_meta(|m| m.allowed_files.retain(|a| !gone.contains(a)))?;
            }
        }
        Ok(CommandResult::Ok)
    }

    // Sub Sessions follow their parent.
    pub(in crate::host) async fn cmd_archive_session(&self, session_id: SessionId) -> anyhow::Result<CommandResult> {
        let session = self.session(&session_id)?;
        for child in self.children(&session_id).into_iter().filter(|c| !c.meta().archived) {
            self.terminals.kill_all(&child.id());
            let closed = self.apps.stop_session(&child.id()).await;
            if let Err(e) = child.archive().await {
                self.reopen_apps(&child, closed);
                return Err(e);
            }
        }
        self.terminals.kill_all(&session_id);
        let closed = self.apps.stop_session(&session_id).await;
        if let Err(e) = session.archive().await {
            self.reopen_apps(&session, closed);
            return Err(e);
        }
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) fn cmd_set_session_title(&self, session_id: SessionId, title: String) -> anyhow::Result<CommandResult> {
        self.session(&session_id)?.set_title(&title)?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) fn cmd_reset_session_title(&self, session_id: SessionId) -> anyhow::Result<CommandResult> {
        self.session(&session_id)?.reset_title()?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) fn cmd_mark_session_seen(&self, session_id: SessionId) -> anyhow::Result<CommandResult> {
        self.session(&session_id)?.set_unseen(false)?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) async fn cmd_unarchive_session(&self, session_id: SessionId) -> anyhow::Result<CommandResult> {
        self.session(&session_id)?.unarchive().await?;
        self.apps.open_session(&session_id);
        for child in self.children(&session_id).into_iter().filter(|c| c.meta().archived) {
            child.unarchive().await?;
            self.apps.open_session(&child.id());
        }
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) async fn cmd_delete_session(&self, session_id: SessionId, force: bool) -> anyhow::Result<CommandResult> {
        self.delete_session(&session_id, force).await?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) async fn cmd_discard_empty_session(&self, session_id: SessionId) -> anyhow::Result<CommandResult> {
        let discardable = self.sessions.read().get(&session_id).is_some_and(|s| s.is_discardable());
        if discardable {
            self.delete_session(&session_id, false).await?;
        }
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) async fn cmd_resolve_permission(
        &self,
        session_id: SessionId,
        request_id: String,
        option_id: Option<String>,
        global: bool,
    ) -> anyhow::Result<CommandResult> {
        self.session(&session_id)?.resolve_permission(&request_id, option_id, global).await?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) async fn cmd_set_config_option(
        &self,
        session_id: SessionId,
        thread_id: Option<ThreadId>,
        config_id: String,
        value: String,
    ) -> anyhow::Result<CommandResult> {
        self.session(&session_id)?.set_config_option(thread_id, config_id, value).await?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) async fn cmd_set_mode(&self, session_id: SessionId, thread_id: Option<ThreadId>, mode_id: String) -> anyhow::Result<CommandResult> {
        self.session(&session_id)?.set_mode(thread_id, mode_id).await?;
        Ok(CommandResult::Ok)
    }
}
