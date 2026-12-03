//! Commands: Apps (ADR 0035). The Harness MCP's app tools use the same methods.

use std::sync::Arc;

use crate::api::*;
use crate::host::Harness;
use crate::session::Session;

impl Harness {
    /// The running Apps (the adapter asks `is_proxy_port`).
    pub fn apps(&self) -> &crate::apps::Apps {
        &self.apps
    }

    /// Starts the App in its folder; returns at once (see `Apps::start`).
    pub(crate) async fn start_app(&self, session: &Arc<Session>, app_id: &str) -> anyhow::Result<AppInfo> {
        self.ensure_open()?;
        anyhow::ensure!(!session.meta().archived, crate::error::conflict("the Session is archived"));
        let def = session.app(app_id)?;
        let folder = session.app_folder(&def)?;
        self.apps.start(&session.id(), &def, &folder).await
    }

    pub(crate) async fn restart_app(&self, session: &Arc<Session>, app_id: &str) -> anyhow::Result<AppInfo> {
        session.app(app_id)?;
        self.apps.stop(&session.id(), app_id).await;
        self.start_app(session, app_id).await
    }

    /// Stops the App, forgets its log and logs `AppRemoved`.
    pub(crate) async fn remove_app(&self, session: &Arc<Session>, app_id: &str) -> anyhow::Result<()> {
        session.app(app_id)?;
        self.apps.remove(&session.id(), app_id).await;
        session.remove_app(app_id)?;
        self.shared.app_events.emit(AppEvent::AppsChanged { session_id: session.id() });
        Ok(())
    }

    pub(in crate::host) fn cmd_list_apps(&self, session_id: SessionId) -> anyhow::Result<CommandResult> {
        let defs = self.session(&session_id)?.apps()?;
        Ok(CommandResult::Apps { apps: self.apps.list(&session_id, &defs) })
    }

    pub(in crate::host) async fn cmd_app_start(&self, session_id: SessionId, app_id: String) -> anyhow::Result<CommandResult> {
        self.start_app(&self.session(&session_id)?, &app_id).await?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) async fn cmd_app_stop(&self, session_id: SessionId, app_id: String) -> anyhow::Result<CommandResult> {
        self.session(&session_id)?.app(&app_id)?;
        self.apps.stop(&session_id, &app_id).await;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) async fn cmd_app_restart(&self, session_id: SessionId, app_id: String) -> anyhow::Result<CommandResult> {
        self.restart_app(&self.session(&session_id)?, &app_id).await?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) async fn cmd_app_remove(&self, session_id: SessionId, app_id: String) -> anyhow::Result<CommandResult> {
        self.remove_app(&self.session(&session_id)?, &app_id).await?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) fn cmd_app_log_read(&self, session_id: SessionId, app_id: String, from: u64) -> anyhow::Result<CommandResult> {
        self.session(&session_id)?;
        let (lines, next) = self.apps.read_log(&session_id, &app_id, from);
        Ok(CommandResult::AppLog { lines, next })
    }
}
