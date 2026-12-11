//! Commands: Linear and the GitHub connection (Settings > Integrations).

use crate::api::*;
use crate::host::Harness;

impl Harness {
    pub(in crate::host) async fn cmd_linear_status(&self, refresh: bool) -> anyhow::Result<CommandResult> {
        Ok(CommandResult::LinearStatus { status: self.shared.linear.status(refresh).await })
    }

    pub(in crate::host) async fn cmd_linear_set_key(&self, key: String) -> anyhow::Result<CommandResult> {
        self.shared.linear.set_key(&key).await?;
        self.shared.app_events.emit(AppEvent::LinearChanged);
        self.cmd_linear_status(false).await
    }

    pub(in crate::host) async fn cmd_linear_clear_key(&self) -> anyhow::Result<CommandResult> {
        self.shared.linear.clear_key().await?;
        self.shared.app_events.emit(AppEvent::LinearChanged);
        self.cmd_linear_status(false).await
    }

    pub(in crate::host) async fn cmd_lookup_issues(&self, keys: Vec<String>) -> anyhow::Result<CommandResult> {
        Ok(CommandResult::LinearIssues { issues: self.shared.linear.lookup(&keys).await? })
    }

    pub(in crate::host) async fn cmd_search_issues(&self, query: Option<String>) -> anyhow::Result<CommandResult> {
        Ok(CommandResult::LinearSearch { issues: self.shared.linear.search(query.as_deref()).await? })
    }

    pub(in crate::host) async fn cmd_github_status(&self) -> anyhow::Result<CommandResult> {
        Ok(CommandResult::GithubStatus { login: self.shared.pr_refs.me().await })
    }
}
