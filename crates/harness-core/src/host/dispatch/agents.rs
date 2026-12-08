//! Commands: agents.

use std::collections::{BTreeMap, HashMap};

use crate::api::*;
use crate::host::Harness;

impl Harness {
    pub(in crate::host) fn cmd_list_agents(&self) -> anyhow::Result<CommandResult> {
        Ok(CommandResult::Agents { agents: self.shared.agents.list() })
    }

    pub(in crate::host) async fn cmd_list_registry(&self, refresh: bool) -> anyhow::Result<CommandResult> {
        Ok(CommandResult::Registry { agents: self.shared.agents.registry(refresh).await? })
    }

    pub(in crate::host) async fn cmd_install_agent(&self, registry_id: String, allow_unverified: bool) -> anyhow::Result<CommandResult> {
        // An update reports its steps as the Agent's update state.
        Ok(CommandResult::AgentInstalled { agent: self.shared.updates.install(&self.shared, &registry_id, allow_unverified).await? })
    }

    pub(in crate::host) fn cmd_get_agent_updates(&self) -> anyhow::Result<CommandResult> {
        Ok(CommandResult::AgentUpdates { updates: self.shared.updates.snapshot(&self.shared) })
    }

    pub(in crate::host) async fn cmd_check_agent_updates(&self) -> anyhow::Result<CommandResult> {
        Ok(CommandResult::AgentUpdates { updates: self.shared.updates.check(&self.shared).await })
    }

    pub(in crate::host) fn cmd_update_agents(&self, agent_ids: Vec<String>, now: bool) -> anyhow::Result<CommandResult> {
        Ok(CommandResult::AgentUpdates { updates: self.shared.updates.enqueue(&self.shared, &agent_ids, now) })
    }

    pub(in crate::host) fn cmd_dismiss_agent_updates(&self, agent_ids: Vec<String>) -> anyhow::Result<CommandResult> {
        let known = self.shared.updates.snapshot(&self.shared);
        self.shared.agent_prefs.edit_state(|st| {
            for u in known.updates.iter().filter(|u| agent_ids.contains(&u.agent_id)) {
                st.later.insert(u.agent_id.clone(), u.latest.clone());
            }
        })?;
        Ok(CommandResult::AgentUpdates { updates: self.shared.updates.changed(&self.shared) })
    }

    pub(in crate::host) fn cmd_skip_agent_version(&self, agent_id: String, version: String, skip: bool) -> anyhow::Result<CommandResult> {
        if version.trim().is_empty() {
            return Err(crate::error::invalid("no version to skip"));
        }
        self.shared.agent_prefs.skip(&agent_id, &version, skip)?;
        Ok(CommandResult::AgentUpdates { updates: self.shared.updates.changed(&self.shared) })
    }

    pub(in crate::host) fn cmd_set_agent_update_prefs(&self, prefs: UpdatePrefs) -> anyhow::Result<CommandResult> {
        self.shared.agent_prefs.set_update_prefs(prefs)?;
        self.shared.updates.wake();
        Ok(CommandResult::AgentUpdates { updates: self.shared.updates.changed(&self.shared) })
    }

    fn installed(&self, agent_id: &str) -> anyhow::Result<AgentInfo> {
        self.shared.agents.get(agent_id).ok_or_else(|| crate::error::not_found(format!("no Agent {agent_id}")))
    }

    pub(in crate::host) async fn cmd_get_agent_settings(&self, agent_id: String) -> anyhow::Result<CommandResult> {
        let spec = self.installed(&agent_id)?;
        Ok(CommandResult::AgentSettings { settings: self.agent_settings(spec).await? })
    }

    pub(in crate::host) async fn cmd_set_agent_options(&self, agent_id: String, values: BTreeMap<String, Option<String>>) -> anyhow::Result<CommandResult> {
        let spec = self.installed(&agent_id)?;
        self.shared.agent_prefs.set_options(&spec, values)?;
        Ok(CommandResult::AgentSettings { settings: self.agent_settings(spec).await? })
    }

    pub(in crate::host) async fn cmd_set_agent_env(
        &self,
        agent_id: String,
        env: Vec<EnvVar>,
        secrets: BTreeMap<String, String>,
    ) -> anyhow::Result<CommandResult> {
        let spec = self.installed(&agent_id)?;
        let shared = self.shared.clone();
        tokio::task::spawn_blocking(move || shared.agent_prefs.set_env(&agent_id, env, secrets)).await??;
        Ok(CommandResult::AgentSettings { settings: self.agent_settings(spec).await? })
    }

    pub(in crate::host) async fn cmd_list_agent_processes(&self, agent_id: Option<String>) -> anyhow::Result<CommandResult> {
        Ok(CommandResult::AgentProcesses { processes: self.agent_processes(agent_id.as_deref()).await })
    }

    pub(in crate::host) async fn cmd_restart_agent_processes(&self, session_ids: Vec<SessionId>) -> anyhow::Result<CommandResult> {
        let (mut restarted, mut skipped) = (Vec::new(), Vec::new());
        for id in session_ids {
            let slot = self.session(&id)?;
            let slot = slot.agent_slot();
            if slot.stamp().is_none() {
                continue;
            }
            if slot.status() == SessionStatus::Idle {
                slot.restart("restarted for new Agent settings").await;
                restarted.push(id);
            } else {
                skipped.push(id);
            }
        }
        Ok(CommandResult::AgentsRestarted { restarted, skipped })
    }

    pub(in crate::host) async fn cmd_list_agent_accounts(&self) -> anyhow::Result<CommandResult> {
        Ok(CommandResult::AgentAccounts { agents: self.agent_accounts().await })
    }

    /// Every installed Agent's accounts, with how many unarchived Sessions use each.
    async fn agent_accounts(&self) -> Vec<AgentAccountsInfo> {
        let mut used: HashMap<String, BTreeMap<String, u32>> = HashMap::new();
        for s in self.sessions.read().values() {
            let m = s.meta();
            if let (false, Some(a)) = (m.archived, m.account) {
                *used.entry(m.agent.id).or_default().entry(a).or_default() += 1;
            }
        }
        let specs = self.shared.agents.list();
        let mut all: Vec<AgentAccountsInfo> =
            specs.iter().map(|spec| self.shared.agent_prefs.accounts_info(spec, used.get(&spec.id).unwrap_or(&BTreeMap::new()))).collect();
        // Who each account is signed in as: reads the Agents' own files.
        let jobs: Vec<(AgentInfo, Vec<AccountInfo>)> = specs.into_iter().zip(&all).map(|(spec, info)| (spec, info.accounts.clone())).collect();
        let found = tokio::task::spawn_blocking(move || {
            jobs.iter().map(|(spec, accs)| accs.iter().map(|a| crate::agent_prefs::account_identity(spec, a)).collect::<Vec<_>>()).collect::<Vec<_>>()
        })
        .await;
        if let Ok(found) = found {
            for (info, ids) in all.iter_mut().zip(found) {
                for (acc, id) in info.accounts.iter_mut().zip(ids) {
                    acc.identity = id;
                }
            }
        }
        all
    }

    pub(in crate::host) async fn cmd_save_agent_account(&self, agent_id: String, account: AgentAccount) -> anyhow::Result<CommandResult> {
        let spec = self.installed(&agent_id)?;
        self.shared.agent_prefs.save_account(&spec, account)?;
        Ok(CommandResult::AgentAccounts { agents: self.agent_accounts().await })
    }

    pub(in crate::host) async fn cmd_remove_agent_account(&self, agent_id: String, account_id: String) -> anyhow::Result<CommandResult> {
        let removal = self.account_claims.begin_removal(&agent_id, &account_id, || {
            self.sessions
                .read()
                .values()
                .filter(|s| s.meta().agent.id == agent_id && s.meta().account.as_deref() == Some(account_id.as_str()) && !s.meta().archived)
                .count()
        })?;
        let shared = self.shared.clone();
        tokio::task::spawn_blocking(move || {
            let _removal = removal;
            shared.agent_prefs.remove_account(&agent_id, &account_id)
        })
        .await??;
        Ok(CommandResult::AgentAccounts { agents: self.agent_accounts().await })
    }

    pub(in crate::host) async fn cmd_set_default_agent_account(&self, agent_id: String, account_id: String) -> anyhow::Result<CommandResult> {
        self.shared.agent_prefs.set_default_account(&agent_id, &account_id)?;
        Ok(CommandResult::AgentAccounts { agents: self.agent_accounts().await })
    }

    pub(in crate::host) async fn cmd_set_account_rules(&self, agent_id: String, rules: Vec<AccountRule>) -> anyhow::Result<CommandResult> {
        self.shared.agent_prefs.set_rules(&agent_id, rules)?;
        Ok(CommandResult::AgentAccounts { agents: self.agent_accounts().await })
    }

    pub(in crate::host) fn cmd_resolve_agent_account(&self, agent_id: String, folder: Option<String>) -> anyhow::Result<CommandResult> {
        let account_id = self.shared.agent_prefs.resolve(&agent_id, folder.as_deref().filter(|f| !f.trim().is_empty()).map(std::path::Path::new));
        Ok(CommandResult::Account { account_id })
    }

    async fn agent_settings(&self, spec: AgentInfo) -> anyhow::Result<AgentSettingsInfo> {
        let (shared, id) = (self.shared.clone(), spec.id.clone());
        let (options, env) = tokio::task::spawn_blocking(move || shared.agent_prefs.view(&id)).await?;
        Ok(AgentSettingsInfo {
            catalog: crate::agent_prefs::catalog_of(&spec),
            options,
            env,
            harness_env: crate::agent_quirks::extra_env().into_iter().map(|(k, v)| (k.to_owned(), v.to_owned())).collect(),
            processes: self.agent_processes(Some(&spec.id)).await,
            agent_id: spec.id,
            spec_env: spec.env,
        })
    }

    /// Running Agent processes (of `agent_id`, or all), each marked stale when a new start would
    /// get another version or env.
    pub(crate) async fn agent_processes(&self, agent_id: Option<&str>) -> Vec<AgentProcessInfo> {
        let sessions: Vec<_> = self.sessions.read().values().filter(|s| agent_id.is_none_or(|a| s.meta().agent.id == a)).cloned().collect();
        let mut expected: HashMap<(String, Option<String>), Option<crate::acp::LaunchStamp>> = HashMap::new();
        let mut out = Vec::new();
        for s in sessions {
            let Some(stamp) = s.agent_slot().stamp() else { continue };
            let meta = s.meta();
            let spec = self.shared.agents.get(&meta.agent.id).unwrap_or(meta.agent.clone());
            let key = (spec.id.clone(), meta.account.clone());
            if !expected.contains_key(&key) {
                // A removed account: no new start would match.
                let launch = crate::acp::user_launch(&self.shared, &spec, meta.account.as_deref(), Vec::new()).await.ok();
                expected.insert(key.clone(), launch.map(|(l, _)| l.stamp(spec.version.clone())));
            }
            out.push(AgentProcessInfo {
                stale: expected.get(&key).and_then(Option::as_ref) != Some(&stamp),
                working: s.agent_slot().status() != SessionStatus::Idle,
                session_id: meta.id,
                title: meta.title,
                agent_id: meta.agent.id,
                version: stamp.version,
            });
        }
        out.sort_by(|a, b| a.title.cmp(&b.title).then_with(|| a.session_id.cmp(&b.session_id)));
        out
    }

    pub(in crate::host) async fn cmd_rollback_agent(&self, agent_id: String) -> anyhow::Result<CommandResult> {
        Ok(CommandResult::AgentInstalled { agent: self.shared.agents.rollback(&agent_id).await? })
    }

    pub(in crate::host) fn cmd_hold_agent_version(&self, agent_id: String, hold: bool) -> anyhow::Result<CommandResult> {
        Ok(CommandResult::AgentInstalled { agent: self.shared.agents.hold(&agent_id, hold)? })
    }

    pub(in crate::host) fn cmd_add_custom_agent(
        &self,
        name: String,
        command: String,
        args: Vec<String>,
        env: std::collections::BTreeMap<String, String>,
    ) -> anyhow::Result<CommandResult> {
        Ok(CommandResult::AgentInstalled { agent: self.shared.agents.add_custom(name, command, args, env)? })
    }

    pub(in crate::host) fn cmd_remove_agent(&self, agent_id: String) -> anyhow::Result<CommandResult> {
        self.shared.agents.remove(&agent_id)?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) async fn cmd_authenticate(&self, session_id: SessionId, method_id: String) -> anyhow::Result<CommandResult> {
        self.session(&session_id)?.authenticate(method_id).await?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) async fn cmd_open_auth_terminal(&self, session_id: SessionId, method_id: String) -> anyhow::Result<CommandResult> {
        self.session(&session_id)?.open_auth_terminal(&method_id).await?;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) async fn cmd_auth_in_terminal(
        &self,
        session_id: SessionId,
        thread_id: Option<ThreadId>,
        method_id: String,
    ) -> anyhow::Result<CommandResult> {
        let terminal_id = self.session(&session_id)?.auth_in_terminal(&self.terminals, &method_id, thread_id).await?;
        Ok(CommandResult::TerminalOpened { terminal_id })
    }

    pub(in crate::host) async fn cmd_list_mcp_servers(&self) -> anyhow::Result<CommandResult> {
        // The lock can be held by a save writing `mcp.json`.
        Ok(CommandResult::McpServers { servers: self.shared.library_blocking(|lib| lib.list()).await? })
    }

    pub(in crate::host) async fn cmd_save_mcp_server(
        &self,
        server: McpServerDef,
        secrets: std::collections::BTreeMap<String, String>,
    ) -> anyhow::Result<CommandResult> {
        let server = self.shared.library_blocking(move |lib| lib.save(server, secrets)).await??;
        Ok(CommandResult::McpServerSaved { server })
    }

    pub(in crate::host) async fn cmd_remove_mcp_server(&self, server_id: String) -> anyhow::Result<CommandResult> {
        self.shared.library_blocking(move |lib| lib.remove(&server_id)).await??;
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) fn cmd_list_permission_rules(&self) -> anyhow::Result<CommandResult> {
        Ok(CommandResult::PermissionRules { rules: self.shared.policy.list() })
    }

    pub(in crate::host) fn cmd_add_permission_rule(&self, rule: NewPermissionRule) -> anyhow::Result<CommandResult> {
        Ok(CommandResult::PermissionRuleAdded { rule: self.shared.policy.add(rule)? })
    }

    pub(in crate::host) fn cmd_remove_permission_rule(&self, rule_id: String) -> anyhow::Result<CommandResult> {
        self.shared.policy.remove(&rule_id)?;
        Ok(CommandResult::Ok)
    }
}
