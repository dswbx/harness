//! Commands: frontend.

use crate::api::*;
use crate::host::Harness;

impl Harness {
    pub(in crate::host) fn cmd_list_frontends(&self) -> anyhow::Result<CommandResult> {
        Ok(CommandResult::Frontends { frontends: self.shared.frontends.read().clone() })
    }

    pub(in crate::host) async fn cmd_frontend_read(&self, session_id: SessionId, path: String) -> anyhow::Result<CommandResult> {
        let session = self.session(&session_id)?;
        let (content, hash, path) = tokio::task::spawn_blocking(move || {
            let (content, hash) = session.frontend_read(&path)?;
            anyhow::Ok((content, hash, session.frontend_path(&path)?.display().to_string()))
        })
        .await??;
        Ok(CommandResult::FrontendFile { content, hash, path })
    }

    pub(in crate::host) async fn cmd_panel_source_read(&self, session_id: SessionId, name: String) -> anyhow::Result<CommandResult> {
        let session = self.session(&session_id)?;
        let (content, hash, mtime_ms, path) = tokio::task::spawn_blocking(move || {
            let (content, hash) = session.panel_source_read(&name)?;
            let dir = session.panels_dir();
            let path = crate::panels::source_path(&dir, &name)?.display().to_string();
            anyhow::Ok((content, hash, crate::panels::mtime_ms(&dir, &name).unwrap_or(0), path))
        })
        .await?
        .map_err(|e| crate::error::not_found(format!("{e:#}")))?;
        Ok(CommandResult::PanelSource { content, hash, mtime_ms, path })
    }

    pub(in crate::host) async fn cmd_panel_source_write(
        &self,
        session_id: SessionId,
        name: String,
        content: String,
        base_hash: Option<String>,
    ) -> anyhow::Result<CommandResult> {
        let session = self.session(&session_id)?;
        let hash = tokio::task::spawn_blocking(move || session.panel_source_write(&name, &content, base_hash.as_deref())).await??;
        Ok(CommandResult::FileHash { hash })
    }

    pub(in crate::host) fn cmd_get_state(&self, session_id: SessionId) -> anyhow::Result<CommandResult> {
        Ok(CommandResult::State { state: self.session(&session_id)?.state()? })
    }

    pub(in crate::host) fn cmd_patch_state(&self, session_id: SessionId, ops: Vec<StatePatchOp>) -> anyhow::Result<CommandResult> {
        self.session(&session_id)?.patch_state(None, ops, crate::api::StateWriter::User)?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) fn cmd_report_frontend_error(
        &self,
        session_id: SessionId,
        tool: String,
        item: String,
        message: String,
    ) -> anyhow::Result<CommandResult> {
        self.session(&session_id)?.report_frontend_error(&tool, &item, &message)?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) fn cmd_claim_frontend_request(&self, session_id: SessionId, request_id: String) -> anyhow::Result<CommandResult> {
        Ok(CommandResult::Claimed { claimed: self.session(&session_id)?.claim_frontend_request(&request_id) })
    }

    pub(in crate::host) fn cmd_answer_frontend_request(
        &self,
        session_id: SessionId,
        request_id: String,
        answer: FrontendAnswer,
    ) -> anyhow::Result<CommandResult> {
        self.session(&session_id)?.answer_frontend_request(&request_id, answer);
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) fn cmd_edit_panel(
        &self,
        session_id: SessionId,
        item_id: String,
        title: Option<String>,
        icon: Option<String>,
    ) -> anyhow::Result<CommandResult> {
        self.session(&session_id)?.edit_panel(&item_id, title, icon)?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) async fn cmd_delete_panel(&self, session_id: SessionId, item_id: String) -> anyhow::Result<CommandResult> {
        let session = self.session(&session_id)?;
        tokio::task::spawn_blocking(move || session.delete_panel(&item_id)).await??;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) fn cmd_frontend_read_image(&self, session_id: SessionId, path: String) -> anyhow::Result<CommandResult> {
        let (mime, data) = self.session(&session_id)?.frontend_read_image(&path)?;
        Ok(CommandResult::Attachment { mime, data })
    }

    pub(in crate::host) async fn cmd_frontend_write(
        &self,
        session_id: SessionId,
        path: String,
        content: String,
        base_hash: Option<String>,
    ) -> anyhow::Result<CommandResult> {
        let session = self.session(&session_id)?;
        let hash = tokio::task::spawn_blocking(move || session.frontend_write(&path, &content, base_hash.as_deref())).await??;
        Ok(CommandResult::FileHash { hash })
    }

    pub(in crate::host) fn cmd_frontend_list(&self, session_id: SessionId, dir: String) -> anyhow::Result<CommandResult> {
        Ok(CommandResult::Files { files: self.session(&session_id)?.frontend_list(&dir)? })
    }

    pub(in crate::host) async fn cmd_frontend_add_files(
        &self,
        session_id: SessionId,
        dir: String,
        files: Vec<AttachmentInput>,
    ) -> anyhow::Result<CommandResult> {
        let session = self.session(&session_id)?;
        let files = tokio::task::spawn_blocking(move || session.frontend_add_files(&dir, files)).await??;
        Ok(CommandResult::AddedFiles { files })
    }

    pub(in crate::host) async fn cmd_frontend_add_source_files(
        &self,
        session_id: SessionId,
        dir: String,
        sources: Vec<String>,
    ) -> anyhow::Result<CommandResult> {
        let session = self.session(&session_id)?;
        let files = tokio::task::spawn_blocking(move || session.frontend_add_sources(&dir, &sources)).await??;
        Ok(CommandResult::AddedFiles { files })
    }

    pub(in crate::host) async fn cmd_frontend_copy_files(
        &self,
        session_id: SessionId,
        dir: String,
        from_session_id: SessionId,
        paths: Vec<String>,
    ) -> anyhow::Result<CommandResult> {
        let session = self.session(&session_id)?;
        let from = self.session(&from_session_id)?;
        let files = tokio::task::spawn_blocking(move || session.frontend_add_from(&dir, &from, &paths)).await??;
        Ok(CommandResult::AddedFiles { files })
    }

    pub(in crate::host) async fn cmd_frontend_open_file(&self, session_id: SessionId, path: String) -> anyhow::Result<CommandResult> {
        self.session(&session_id)?.frontend_open_file(&path).await?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) async fn cmd_frontend_link_preview(
        &self,
        session_id: SessionId,
        url: String,
        fresh: bool,
        image_dir: Option<String>,
    ) -> anyhow::Result<CommandResult> {
        let session = self.session(&session_id)?;
        let mut preview = crate::link_preview::preview(&url, fresh).await?;
        if let (Some(dir), Some(image)) = (image_dir, preview.image.clone()) {
            // Named by its content: reading the same preview again reuses the stored file.
            let stored = match crate::link_preview::fetch_image(&image).await {
                Ok((name, mime, bytes)) => {
                    tokio::task::spawn_blocking(move || session.frontend_store_image(&dir, name, mime, &bytes)).await.map_err(anyhow::Error::from).flatten()
                }
                Err(e) => Err(e),
            };
            // An image that cannot be read or stored is no error: the card falls back to `image`.
            preview.image_file = stored.inspect_err(|e| tracing::debug!("link preview image not stored: {e:#}")).ok();
        }
        Ok(CommandResult::LinkPreview { preview })
    }
}
