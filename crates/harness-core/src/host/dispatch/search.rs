//! Commands: search (ADR 0037). The index reads Sessions, Shared Artifacts and Tasks through
//! `HostSources`; queries run on the blocking pool with the live Terminal and App scan beside them.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Weak};

use crate::api::*;
use crate::host::Harness;
use crate::search::{FileDoc, FileSource, SessionSource, Signal, Sources};
use crate::session::Shared;

/// Live hits per Terminal or App, and in all.
const LIVE_PER_BUFFER: usize = 5;
const LIVE_MAX: usize = 20;

struct HostSources(Weak<Shared>);

impl HostSources {
    fn host(&self) -> Option<Arc<Harness>> {
        self.0.upgrade()?.host().ok()
    }
}

fn source_of(s: &crate::session::Session) -> SessionSource {
    let m = s.meta();
    let branch = m.workspace.worktree.as_ref().map(|w| w.branch.clone()).or_else(|| crate::git::head_branch(Path::new(&m.folder)));
    SessionSource {
        id: m.id.clone(),
        dir: s.dir().to_owned(),
        title: m.title.clone(),
        folder: m.folder.clone(),
        branch,
        agent: m.agent.name.clone(),
        archived: m.archived,
        updated_ms: s.log().last_ts_ms().unwrap_or(m.created_ms),
    }
}

impl Sources for HostSources {
    fn sessions(&self) -> Option<Vec<SessionSource>> {
        let host = self.host()?;
        let sessions: Vec<_> = host.sessions.read().values().cloned().collect();
        Some(sessions.iter().map(|s| source_of(s)).collect())
    }

    fn session(&self, id: &str) -> Option<SessionSource> {
        let session = self.host()?.sessions.read().get(id).cloned()?;
        Some(source_of(&session))
    }

    fn shared(&self) -> Option<Vec<FileSource>> {
        let shared = self.0.upgrade()?;
        Some(shared.artifacts.list(None).into_iter().map(|e| FileSource { id: e.meta.id, version: e.meta.updated_ms }).collect())
    }

    fn shared_doc(&self, id: &str) -> Option<FileDoc> {
        let shared = self.0.upgrade()?;
        let read = shared.artifacts.read(id).ok()?;
        let body = match read.meta.kind {
            SharedKind::Md => read.content,
            SharedKind::Html => crate::search::extract::strip_html(&read.content),
            SharedKind::Ui => serde_json::from_str(&read.content).map(|v| crate::search::extract::json_strings(&v)).unwrap_or_default(),
        };
        Some(FileDoc { title: read.meta.title, body, ts_ms: read.meta.updated_ms })
    }

    fn tasks(&self) -> Option<Vec<FileSource>> {
        let shared = self.0.upgrade()?;
        Some(shared.tasks.list().into_iter().map(|t| FileSource { id: t.id, version: t.updated_ms }).collect())
    }

    fn task_doc(&self, id: &str) -> Option<FileDoc> {
        let shared = self.0.upgrade()?;
        let task = shared.tasks.get(id).ok()?;
        Some(FileDoc { title: task.title, body: task.body, ts_ms: task.updated_ms })
    }

    /// A Turn in flight (working, or waiting on the user mid-Turn): embed its text after it ends.
    fn busy(&self, session_id: &str) -> bool {
        self.host().and_then(|h| h.sessions.read().get(session_id).cloned()).is_some_and(|s| s.agent_slot().status() != SessionStatus::Idle)
    }
}

/// Starts the indexer and feeds it the AppEvents that change what it indexes.
pub(in crate::host) fn start_search(shared: &Arc<Shared>) {
    shared.search.start(Arc::new(HostSources(Arc::downgrade(shared))));
    let notifier = shared.search.notifier();
    let weak = Arc::downgrade(shared);
    shared.app_events.subscribe(Box::new(move |e| {
        let signal = match e {
            // Its Session is not busy anymore: the embed worker may take its text now.
            AppEvent::TurnFinished { .. } => {
                if let Some(shared) = weak.upgrade() {
                    shared.search.wake_embed();
                }
                return true;
            }
            AppEvent::SessionsChanged => Signal::Meta(None),
            AppEvent::SessionStatus { session_id, .. } => Signal::Meta(Some(session_id.clone())),
            AppEvent::PanelSourceChanged { session_id, .. } => Signal::Panels(session_id.clone()),
            AppEvent::SharedArtifactChanged { .. } | AppEvent::SharedArtifactsChanged => Signal::Shared,
            AppEvent::TasksChanged { .. } => Signal::Tasks,
            _ => return true,
        };
        notifier.send(signal);
        true
    }));
}

impl Harness {
    pub(in crate::host) async fn cmd_search(
        &self,
        query: String,
        scopes: Vec<SearchScope>,
        filters: SearchFilters,
        limit: Option<u32>,
        semantic: bool,
    ) -> anyhow::Result<CommandResult> {
        // Archive state and titles from the Sessions now: the index may lag a little.
        let live: HashMap<SessionId, (bool, String)> = self.sessions.read().values().map(|s| (s.id(), (s.meta().archived, s.meta().title))).collect();
        let (shared, terminals, apps) = (self.shared.clone(), self.terminals.clone(), self.apps.clone());
        tokio::task::spawn_blocking(move || {
            let index = shared.search.state();
            let (mut hits, counts) = match shared.search.query(&query, &scopes, &filters, limit, semantic) {
                Ok(r) => r,
                Err(e) => {
                    tracing::warn!("search: {e:#}");
                    (Vec::new(), Vec::new())
                }
            };
            hits.retain(|h| match &h.session_id {
                None => true,
                Some(sid) => live.get(sid).is_some_and(|(archived, _)| filters.include_archived || !archived),
            });
            for h in &mut hits {
                if matches!(h.kind, SearchKind::UserMessage | SearchKind::AgentMessage)
                    && let Some((_, title)) = h.session_id.as_ref().and_then(|s| live.get(s))
                {
                    h.title = title.clone();
                }
            }
            if scopes.is_empty() || scopes.contains(&SearchScope::Live) {
                hits.extend(live_hits(&query, &filters, &live, &terminals, &apps));
            }
            Ok(CommandResult::SearchResults { hits, counts, index, semantic: shared.search.semantic_progress() })
        })
        .await?
    }

    pub(in crate::host) fn cmd_rebuild_search_index(&self) -> anyhow::Result<CommandResult> {
        self.shared.search.rebuild();
        Ok(CommandResult::Ok)
    }

    pub(in crate::host) async fn cmd_remove_semantic_downloads(&self) -> anyhow::Result<CommandResult> {
        self.semantic.remove_downloads().await?;
        Ok(CommandResult::Ok)
    }

    /// Semantic search state now (Off, Downloading, Embedding, ...). For tests.
    #[doc(hidden)]
    pub fn semantic_state(&self) -> SemanticState {
        self.shared.search.semantic_progress()
    }

    /// Writes every Session Log to disk, then waits until the Search Index has read everything.
    /// For tests.
    #[doc(hidden)]
    pub async fn search_flush(&self) -> bool {
        let sessions: Vec<_> = self.sessions.read().values().cloned().collect();
        let shared = self.shared.clone();
        tokio::task::spawn_blocking(move || {
            sessions.iter().for_each(|s| s.log().sync_or_report());
            shared.search.flush(std::time::Duration::from_secs(30))
        })
        .await
        .unwrap_or(false)
    }

    /// Whether the indexer thread runs. For tests.
    #[doc(hidden)]
    pub fn search_running(&self) -> bool {
        self.shared.search.is_running()
    }
}

fn live_hits(
    query: &str,
    filters: &SearchFilters,
    live: &HashMap<SessionId, (bool, String)>,
    terminals: &crate::terminal::Terminals,
    apps: &crate::apps::Apps,
) -> Vec<SearchHit> {
    let needles = crate::search::live::needles(query);
    if needles.is_empty() {
        return Vec::new();
    }
    let keep = |sid: &SessionId| {
        filters.session_id.as_ref().is_none_or(|s| s == sid) && live.get(sid).is_some_and(|(archived, _)| !archived || filters.include_archived)
    };
    let now = crate::log::now_ms();
    let hit = |kind, sid: SessionId, live_ref, title: String, m: crate::search::live::LiveMatch| SearchHit {
        kind,
        session_id: Some(sid),
        thread_id: None,
        seq: None,
        path: None,
        live: Some(live_ref),
        title,
        snippet: m.snippet,
        title_ranges: Vec::new(),
        snippet_ranges: m.ranges,
        ts_ms: now,
        r#match: SearchMatch::Live,
        more_in_session: 0,
    };
    let mut out: Vec<SearchHit> = terminals
        .search(&needles, LIVE_PER_BUFFER)
        .into_iter()
        .filter(|(sid, _, _)| keep(sid))
        .map(|(sid, id, m)| hit(SearchKind::Terminal, sid, LiveRef::Terminal { terminal_id: id }, format!("Terminal {id}"), m))
        .collect();
    out.extend(
        apps.search(&needles, LIVE_PER_BUFFER)
            .into_iter()
            .filter(|(sid, _, _)| keep(sid))
            .map(|(sid, id, m)| hit(SearchKind::AppLog, sid, LiveRef::App { app_id: id.clone() }, id, m)),
    );
    out.truncate(LIVE_MAX);
    out
}
