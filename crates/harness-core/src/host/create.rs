//! Creating Sessions: `create_session` and the Workspace it needs, and Quick Sessions.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Arc;

use parking_lot::Mutex;

use crate::api::*;
use crate::git::WorktreeMeta;
use crate::host::Harness;
use crate::session::{Session, WorkspaceMeta};

impl Harness {
    /// Creates a Session (Command `CreateSession`, or a Sub Session). The caller tells the windows
    /// (`SessionsChanged`).
    pub(crate) async fn create_session(&self, spec: NewSession) -> anyhow::Result<Arc<Session>> {
        // The Harness MCP (a Sub Session) comes here without passing `execute`.
        if self.shared.closing.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(crate::error::unavailable("the Harness is shutting down"));
        }
        let NewSession { folder, agent_id, frontend_id, title, branch, worktree, new_branch, pr, mcp_servers, parent, initial_config, account } = spec;
        let agent = self.agent(&agent_id)?;
        // Folder Rules match the user's folder, not the Worktree made below.
        let account = match account {
            AccountPick::Resolve => Some(self.shared.agent_prefs.resolve(&agent_id, Some(Path::new(&folder)))),
            AccountPick::Given(id) => id,
        };
        // Held until the Session is listed: the account cannot be removed meanwhile.
        let _claim = account.as_deref().map(|id| self.claim_account(&agent_id, id)).transpose()?;
        if !self.shared.frontends.read().iter().any(|f| f.id == frontend_id) {
            return Err(crate::error::not_found(format!("unknown frontend {frontend_id}")));
        }
        let id = uuid::Uuid::now_v7().to_string();
        let dir = self.data_dir.join("sessions").join(&id);
        let start = match pr {
            Some(n) => Start::Pr { pr: crate::github::view_pr(Path::new(&folder), n).await?, worktree },
            None => Start::Branch { base: branch, new_branch, worktree },
        };
        let title = title.unwrap_or_else(|| match &start {
            Start::Pr { pr: p, .. } => format!("#{} {}", p.number, p.title),
            Start::Branch { .. } => folder_name(&folder),
        });
        let (folder, workspace) = self.prepare_workspace(&id, &title, folder, start).await?;
        let ids = mcp_servers.clone();
        self.shared.library_blocking(move |lib| ids.iter().try_for_each(|m| lib.resolve(m).map(drop))).await??;
        let session = Session::create(&dir, id.clone(), title, folder, agent, frontend_id, workspace, mcp_servers, self.shared.clone())?;
        if parent.is_some() || !initial_config.is_empty() || account.is_some() {
            session.update_meta(|m| {
                m.parent = parent;
                m.initial_config = initial_config;
                m.account = account;
            })?;
        }
        if let Some(folder) = session.meta().repo_folder() {
            let shared = self.shared.clone();
            tokio::spawn(async move { shared.pr_refs.repo_of(&folder).await });
        }
        let session = Arc::new(session);
        self.sessions.write().insert(id, session.clone());
        Ok(session)
    }

    /// Resolves the Workspace Folder: a new Worktree, a checkout, or the folder as is.
    async fn prepare_workspace(&self, id: &str, title: &str, folder: String, start: Start) -> anyhow::Result<(String, WorkspaceMeta)> {
        let folder = std::fs::canonicalize(&folder).map_err(|e| {
            let message = format!("{folder}: {e}");
            if e.kind() == std::io::ErrorKind::NotFound { crate::error::not_found(message) } else { anyhow::anyhow!(message) }
        })?;
        let repo_root = crate::git::repo_root(&folder).await;
        let Some(root) = repo_root.clone() else {
            if !matches!(start, Start::Branch { base: None, new_branch: None, worktree: false }) {
                return Err(crate::error::invalid(format!("{} is not in a git repository", folder.display())));
            }
            return Ok((folder.display().to_string(), WorkspaceMeta::default()));
        };
        let repo_name = root.file_name().map(|n| n.to_owned()).unwrap_or_else(|| "repo".into());
        let base = crate::git::worktree_base(&root, &crate::git::worktree_dir(&self.data_dir));
        let dest = base.join(id).join(repo_name);
        if matches!(start, Start::Pr { worktree: true, .. } | Start::Branch { worktree: true, .. })
            && let Err(e) = crate::git::exclude_in_repo(&root, &base).await
        {
            tracing::warn!("could not exclude {} from git: {e:#}", base.display());
        }
        let short = &id[id.len() - 6..];
        let prefix = self.resolve_branch_prefix(&crate::git::branch_prefix(&self.data_dir)).await;
        let pr_branch = |n: u32| crate::git::prefixed(&prefix, &format!("pr-{n}-{short}"));
        let rel = folder.strip_prefix(&root).unwrap_or(Path::new("")).to_owned();
        let in_worktree = |wt: WorktreeMeta, pr: Option<u32>| {
            (
                dest.join(&rel).display().to_string(),
                WorkspaceMeta { repo_root: Some(dest.clone()), worktree: Some(wt), base: None, pr, branch_pr: None, pr_status: None },
            )
        };
        match start {
            Start::Pr { pr, worktree: true } => {
                if let Some(parent) = dest.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                crate::git::git(&root, &["worktree", "add", "--detach", &dest.display().to_string()]).await?;
                let fallback = pr_branch(pr.number);
                let branch = match crate::github::checkout_pr(&dest, pr.number, &fallback).await {
                    Ok(b) => b,
                    Err(e) => {
                        let _ = crate::git::git(&root, &["worktree", "remove", "--force", &dest.display().to_string()]).await;
                        return Err(e);
                    }
                };
                Ok(in_worktree(WorktreeMeta { repo_root: root, path: dest.clone(), branch, base: pr.base }, Some(pr.number)))
            }
            Start::Pr { pr, worktree: false } => {
                if crate::git::is_dirty(&root).await? {
                    return Err(crate::error::conflict("the folder has uncommitted changes; commit or stash them, or use a Worktree"));
                }
                crate::github::checkout_pr(&root, pr.number, &pr_branch(pr.number)).await?;
                Ok((
                    folder.display().to_string(),
                    WorkspaceMeta { repo_root, worktree: None, base: Some(pr.base), pr: Some(pr.number), branch_pr: None, pr_status: None },
                ))
            }
            Start::Branch { base, new_branch, worktree: true } => {
                // `<prefix>/<short id>`; without a prefix, `<title slug>-<short id>` (a bare id says nothing).
                let branch = new_branch
                    .unwrap_or_else(|| if prefix.is_empty() { format!("{}-{short}", crate::git::slug(title)) } else { crate::git::prefixed(&prefix, short) });
                let wt = crate::git::create_worktree(&self.base_fetches, &root, base, branch, &dest).await?;
                Ok(in_worktree(wt, None))
            }
            Start::Branch { base, new_branch, worktree: false } => {
                if let Some(nb) = new_branch {
                    crate::git::create_branch(&root, &nb, base.as_deref()).await?;
                } else if let Some(b) = base
                    && crate::git::current_branch(&root).await?.as_deref() != Some(b.as_str())
                {
                    crate::git::checkout(&root, &b).await?;
                }
                Ok((folder.display().to_string(), WorkspaceMeta { repo_root, worktree: None, base: None, pr: None, branch_pr: None, pr_status: None }))
            }
        }
    }

    #[allow(clippy::too_many_arguments, reason = "the fields of Command::CreateSession")]
    pub(in crate::host) async fn cmd_create_session(
        &self,
        folder: String,
        agent_id: String,
        frontend_id: String,
        title: Option<String>,
        branch: Option<String>,
        worktree: bool,
        new_branch: Option<String>,
        pr: Option<u32>,
        mcp_servers: Vec<String>,
        task: Option<TaskStart>,
        account_id: Option<String>,
    ) -> anyhow::Result<CommandResult> {
        if let Some(t) = &task {
            self.check_task_start(t)?;
        }
        let spec = NewSession {
            folder,
            agent_id,
            frontend_id,
            title,
            branch,
            worktree,
            new_branch,
            pr,
            mcp_servers,
            parent: None,
            initial_config: Default::default(),
            account: account_id.map_or(AccountPick::Resolve, |id| AccountPick::Given(Some(id))),
        };
        let session = self.create_session(spec).await?;
        // The Session exists now: a failed link must not fail the Command, or the windows are not
        // told about the Session and the user may create a second one.
        if let Some(t) = task
            && let Err(e) = self.start_from_task(&session, t)
        {
            tracing::warn!("linking session {} to its task: {e:#}", session.id());
        }
        Ok(CommandResult::SessionCreated { session_id: session.id() })
    }

    pub(in crate::host) async fn cmd_create_quick_session(
        &self,
        agent_id: String,
        frontend_id: String,
        title: Option<String>,
        mcp_servers: Vec<String>,
        account_id: Option<String>,
    ) -> anyhow::Result<CommandResult> {
        let agent = self.agent(&agent_id)?;
        let account = account_id.unwrap_or_else(|| self.quick_account(&agent_id));
        let _claim = self.claim_account(&agent_id, &account)?;
        if !self.shared.frontends.read().iter().any(|f| f.id == frontend_id) {
            return Err(crate::error::not_found(format!("unknown frontend {frontend_id}")));
        }
        let ids = mcp_servers.clone();
        self.shared.library_blocking(move |lib| ids.iter().try_for_each(|m| lib.resolve(m).map(drop))).await??;
        let id = uuid::Uuid::now_v7().to_string();
        let folder = self.data_dir.join("quick").join(&id);
        std::fs::create_dir_all(&folder)?;
        let folder = std::fs::canonicalize(&folder)?.display().to_string();
        let title_from_prompt = title.is_none();
        let session = Session::create(
            &self.data_dir.join("sessions").join(&id),
            id.clone(),
            title.unwrap_or_else(|| crate::session::QUICK_TITLE.to_owned()),
            folder,
            agent,
            frontend_id,
            WorkspaceMeta::default(),
            mcp_servers,
            self.shared.clone(),
        )?;
        session.update_meta(|m| {
            m.quick = true;
            m.awaiting_first_prompt = true;
            m.title_from_prompt = title_from_prompt;
            m.account = Some(account);
        })?;
        self.sessions.write().insert(id.clone(), Arc::new(session));
        Ok(CommandResult::SessionCreated { session_id: id })
    }
}

/// Agent Accounts that Sessions being created will use, and accounts being removed. A Session is
/// listed only at the end of its creation (after its Workspace is made), so a removal checks these
/// too: neither waits for the other, one of them fails.
#[derive(Default)]
pub(crate) struct AccountClaims(Arc<Mutex<Claims>>);

#[derive(Default)]
struct Claims {
    /// (Agent id, account id) -> Sessions being created on it.
    creating: HashMap<(String, String), usize>,
    removing: HashSet<(String, String)>,
}

/// An account a Session being created holds; let go when dropped.
pub(crate) struct AccountClaim {
    claims: Arc<Mutex<Claims>>,
    key: (String, String),
}

impl Drop for AccountClaim {
    fn drop(&mut self) {
        let mut c = self.claims.lock();
        if let Some(n) = c.creating.get_mut(&self.key) {
            *n -= 1;
            if *n == 0 {
                c.creating.remove(&self.key);
            }
        }
    }
}

/// An account being removed; no Session can be created on it until this is dropped.
pub(crate) struct AccountRemoval {
    claims: Arc<Mutex<Claims>>,
    key: (String, String),
}

impl Drop for AccountRemoval {
    fn drop(&mut self) {
        self.claims.lock().removing.remove(&self.key);
    }
}

impl AccountClaims {
    /// Claims `account` of `agent_id` for a Session being created, once `check` (that it exists)
    /// passes. Fails while it is being removed.
    fn claim(&self, agent_id: &str, account: &str, check: impl FnOnce() -> anyhow::Result<()>) -> anyhow::Result<AccountClaim> {
        let key = (agent_id.to_owned(), account.to_owned());
        let mut c = self.0.lock();
        if c.removing.contains(&key) {
            return Err(crate::error::conflict(format!("the account {account} is being removed")));
        }
        check()?;
        *c.creating.entry(key.clone()).or_default() += 1;
        Ok(AccountClaim { claims: self.0.clone(), key })
    }

    /// Marks `account` of `agent_id` as being removed, unless Sessions use it: `used` (the listed
    /// ones) plus those being created.
    pub(crate) fn begin_removal(&self, agent_id: &str, account: &str, used: impl FnOnce() -> usize) -> anyhow::Result<AccountRemoval> {
        let key = (agent_id.to_owned(), account.to_owned());
        let mut c = self.0.lock();
        let used = used() + c.creating.get(&key).copied().unwrap_or(0);
        if used > 0 {
            return Err(crate::error::conflict(format!("{used} Session(s) use this account; archive or delete them first")));
        }
        if !c.removing.insert(key.clone()) {
            return Err(crate::error::conflict(format!("the account {account} is being removed")));
        }
        Ok(AccountRemoval { claims: self.0.clone(), key })
    }
}

impl Harness {
    /// Claims an account for a Session being created (see [`AccountClaims`]); errors when it is gone
    /// or this build cannot use it.
    fn claim_account(&self, agent_id: &str, account: &str) -> anyhow::Result<AccountClaim> {
        self.account_claims.claim(agent_id, account, || self.shared.agent_prefs.check_account(agent_id, account))
    }

    /// The account a Quick Session of `agent_id` gets with none asked: the quick default's
    /// (`quick-agent.json`) when it names this Agent, else the Agent's default. No Folder Rules: a
    /// Quick Session has no folder of the user's.
    fn quick_account(&self, agent_id: &str) -> String {
        let prefs = &self.shared.agent_prefs;
        let fixed = crate::app_settings::load(&self.data_dir, AppSettingKey::QuickAgent).and_then(|v| serde_json::from_value::<QuickAgent>(v).ok());
        match fixed {
            Some(QuickAgent::Fixed { agent_id: a, account_id: Some(acc) }) if a == agent_id && prefs.check_account(agent_id, &acc).is_ok() => acc,
            _ => prefs.resolve(agent_id, None),
        }
    }
}

fn folder_name(folder: &str) -> String {
    std::path::Path::new(folder).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| folder.to_owned())
}

/// What `create_session` needs: the fields of `Command::CreateSession`, plus a Sub Session's
/// parent and starting config.
pub(crate) struct NewSession {
    pub folder: String,
    pub agent_id: String,
    pub frontend_id: String,
    pub title: Option<String>,
    pub branch: Option<String>,
    pub worktree: bool,
    pub new_branch: Option<String>,
    pub pr: Option<u32>,
    pub mcp_servers: Vec<String>,
    pub parent: Option<crate::api::SessionParent>,
    pub initial_config: std::collections::BTreeMap<String, String>,
    pub account: AccountPick,
}

/// How a new Session gets its Agent Account.
pub(crate) enum AccountPick {
    /// The first Folder Rule matching the folder, else the Agent's default account.
    Resolve,
    /// This one; `None`: no account (the Agent's own folder), as the parent of a Sub Session.
    Given(Option<String>),
}

/// Where a new Session's work starts.
enum Start {
    Pr { pr: crate::api::PullRequest, worktree: bool },
    Branch { base: Option<String>, new_branch: Option<String>, worktree: bool },
}
