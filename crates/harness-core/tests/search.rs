//! The Search Index (ADR 0037) against the scripted `fake-agent`: what a Turn indexes, archive and
//! delete, and that the index is a pure cache (delete it or rebuild it: the same hits).
#![allow(clippy::unwrap_used, reason = "tests fail loudly")]

mod common;
use common::{fake_agent_bin, wait_until};
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use harness_core::Harness;
use harness_core::api::{
    AgentInfo, Command, CommandResult, EventKind, FrontendManifest, IndexState, SearchFilters, SearchHit, SearchKind, SearchMatch, SearchScope, ThreadStart,
};

fn harness(data: &Path) -> Arc<Harness> {
    let agent = AgentInfo {
        id: "fake".into(),
        name: "Fake".into(),
        command: fake_agent_bin().display().to_string(),
        args: vec![],
        env: Default::default(),
        source: Default::default(),
        version: None,
        icon: None,
        install: Default::default(),
    };
    let options = harness_core::host::Options { restore_retries: vec![Duration::from_millis(1); 3], ..Default::default() };
    let h = Harness::with_options(data.to_owned(), vec![agent], options).unwrap();
    h.register_frontend(FrontendManifest { id: "inspector".into(), name: "I".into(), version: "0".into(), instructions: None, frontend_tools: vec![] });
    h
}

async fn create(h: &Harness, folder: &Path, title: &str) -> String {
    let CommandResult::SessionCreated { session_id } = h
        .execute(Command::CreateSession {
            folder: folder.display().to_string(),
            agent_id: "fake".into(),
            frontend_id: "inspector".into(),
            title: Some(title.into()),
            branch: None,
            worktree: false,
            new_branch: None,
            pr: None,
            mcp_servers: vec![],
            task: None,
            account_id: None,
        })
        .await
        .unwrap()
    else {
        panic!()
    };
    session_id
}

fn ended(h: &Harness, sid: &str) -> usize {
    h.session_events(sid).unwrap().iter().filter(|e| matches!(e.kind, EventKind::TurnEnded { .. })).count()
}

async fn turn(h: &Harness, sid: &str, thread_id: Option<String>, text: &str) {
    let before = ended(h, sid);
    h.execute(Command::Prompt { session_id: sid.into(), thread_id, text: text.into(), attachments: vec![], comment_ids: vec![] }).await.unwrap();
    wait_until("the Turn ends", Duration::from_secs(20), || ended(h, sid) > before).await;
}

async fn search_with(h: &Harness, query: &str, scopes: Vec<SearchScope>, filters: SearchFilters) -> (Vec<SearchHit>, IndexState) {
    let CommandResult::SearchResults { hits, index, .. } =
        h.execute(Command::Search { query: query.into(), scopes, filters, limit: None, semantic: false }).await.unwrap()
    else {
        panic!()
    };
    (hits, index)
}

async fn search(h: &Harness, query: &str) -> Vec<SearchHit> {
    search_with(h, query, vec![], SearchFilters::default()).await.0
}

/// What identifies a hit, without times (a rebuild keeps them, but a restart moves `updated_ms`).
type HitId = (SearchKind, Option<String>, Option<String>, Option<u64>, Option<String>, String);

fn ids(hits: &[SearchHit]) -> Vec<HitId> {
    let mut v: Vec<_> = hits.iter().map(|h| (h.kind, h.session_id.clone(), h.thread_id.clone(), h.seq, h.path.clone(), h.snippet.clone())).collect();
    v.sort_by(|a, b| format!("{a:?}").cmp(&format!("{b:?}")));
    v
}

#[tokio::test(flavor = "multi_thread")]
async fn a_turn_is_found_by_its_user_and_agent_text_at_the_right_seq() {
    let dir = tempfile::tempdir().unwrap();
    let h = harness(&dir.path().join("data"));
    let sid = create(&h, dir.path(), "Agent apps port mapping").await;
    turn(&h, &sid, None, "echo-prompt where does the quokka server bind").await;
    assert!(h.search_flush().await);

    let events = h.session_events(&sid).unwrap();
    let user = events.iter().find(|e| matches!(&e.kind, EventKind::TurnStarted { .. })).unwrap();
    let agent = events.iter().find(|e| matches!(&e.kind, EventKind::AgentMessageChunk { text, .. } if text.contains("quokka"))).unwrap();

    let hits = search(&h, "quokka").await;
    let user_hit = hits.iter().find(|h| h.kind == SearchKind::UserMessage).unwrap();
    assert_eq!((user_hit.seq, user_hit.thread_id.as_ref()), (Some(user.seq), user.thread_id.as_ref()));
    assert_eq!(user_hit.title, "Agent apps port mapping");
    let agent_hit = hits.iter().find(|h| h.kind == SearchKind::AgentMessage).unwrap();
    assert_eq!((agent_hit.seq, agent_hit.thread_id.as_ref()), (Some(agent.seq), agent.thread_id.as_ref()));
    // The highlight is a UTF-16 range of the snippet.
    let utf16: Vec<u16> = agent_hit.snippet.encode_utf16().collect();
    let [s, e] = agent_hit.snippet_ranges[0];
    assert_eq!(String::from_utf16(&utf16[s as usize..e as usize]).unwrap().to_lowercase(), "quokka");

    // Title hit, by prefix.
    let titles = search(&h, "mapp").await;
    let t = titles.iter().find(|h| h.kind == SearchKind::Session).unwrap();
    assert_eq!((t.session_id.as_deref(), t.r#match), (Some(sid.as_str()), SearchMatch::Title));
    h.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn tool_calls_are_not_indexed() {
    let dir = tempfile::tempdir().unwrap();
    let h = harness(&dir.path().join("data"));
    let sid = create(&h, dir.path(), "Tools").await;
    // The fake runs `echo hi` as a tool call titled "Run fake tool".
    turn(&h, &sid, None, "please use a tool").await;
    assert!(h.search_flush().await);
    let tool = h.session_events(&sid).unwrap().into_iter().find_map(|e| match e.kind {
        EventKind::ToolCall { title, .. } => Some(title),
        _ => None,
    });
    assert_eq!(tool.as_deref(), Some("Run fake tool"));
    let messages = |q: &'static str| {
        let h = h.clone();
        async move { search_with(&h, q, vec![SearchScope::Messages], SearchFilters::default()).await.0 }
    };
    assert!(messages("echo").await.is_empty(), "tool call input and output are not indexed");
    assert!(messages("\"run fake\"").await.is_empty(), "tool call titles are not indexed");
    assert!(!search(&h, "tool").await.is_empty(), "the prompt is");
    h.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_side_thread_hit_has_its_own_thread() {
    let dir = tempfile::tempdir().unwrap();
    let h = harness(&dir.path().join("data"));
    let sid = create(&h, dir.path(), "Side").await;
    turn(&h, &sid, None, "first").await;
    let CommandResult::ThreadStarted { thread_id, .. } =
        h.execute(Command::StartSideThread { session_id: sid.clone(), seed: None, source: ThreadStart::Fresh, mode: None, anchor: None }).await.unwrap()
    else {
        panic!()
    };
    turn(&h, &sid, Some(thread_id.clone()), "echo-prompt wombat question").await;
    assert!(h.search_flush().await);
    let hits = search_with(&h, "wombat", vec![SearchScope::Messages], SearchFilters { session_id: Some(sid.clone()), ..Default::default() }).await.0;
    assert_eq!(hits.len(), 2, "{hits:?}");
    assert!(hits.iter().all(|h| h.thread_id.as_deref() == Some(thread_id.as_str())));
    h.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn archive_hides_hits_and_delete_removes_them() {
    let dir = tempfile::tempdir().unwrap();
    let h = harness(&dir.path().join("data"));
    let sid = create(&h, dir.path(), "Archive me").await;
    turn(&h, &sid, None, "echo-prompt platypus").await;
    assert!(h.search_flush().await);
    assert!(!search(&h, "platypus").await.is_empty());

    h.execute(Command::ArchiveSession { session_id: sid.clone() }).await.unwrap();
    assert!(h.search_flush().await);
    assert!(search(&h, "platypus").await.is_empty());
    let all = search_with(&h, "platypus", vec![], SearchFilters { include_archived: true, ..Default::default() }).await.0;
    assert!(!all.is_empty());

    h.execute(Command::DeleteSession { session_id: sid.clone(), force: true }).await.unwrap();
    let all = search_with(&h, "platypus", vec![], SearchFilters { include_archived: true, ..Default::default() }).await.0;
    assert!(all.is_empty(), "{all:?}");
    h.shutdown().await;
}

/// Sessions with a few Turns each, for the cache tests.
async fn fill(h: &Harness, dir: &Path) -> Vec<String> {
    let mut ids = Vec::new();
    for (i, word) in ["narwhal", "pangolin", "axolotl"].iter().enumerate() {
        let sid = create(h, dir, &format!("Made-up session {i}")).await;
        turn(h, &sid, None, &format!("echo-prompt {word} on port 51{i}3")).await;
        turn(h, &sid, None, &format!("echo-prompt second {word} turn")).await;
        ids.push(sid);
    }
    ids
}

#[tokio::test(flavor = "multi_thread")]
async fn deleting_the_index_and_restarting_gives_the_same_hits() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let h = harness(&data);
    fill(&h, dir.path()).await;
    assert!(h.search_flush().await);
    let queries = ["port", "narwhal", "second", "made", "fake"];
    let mut before = Vec::new();
    for q in queries {
        let hits = search(&h, q).await;
        assert!(!hits.is_empty(), "{q}");
        before.push(ids(&hits));
    }
    h.shutdown().await;
    drop(h);

    std::fs::remove_dir_all(data.join("search")).unwrap();
    let h = harness(&data);
    assert!(h.search_flush().await);
    for (q, want) in queries.iter().zip(&before) {
        assert_eq!(&ids(&search(&h, q).await), want, "{q}");
    }
    h.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_rebuild_while_indexing_ends_with_the_same_hits() {
    let dir = tempfile::tempdir().unwrap();
    let h = harness(&dir.path().join("data"));
    fill(&h, dir.path()).await;
    assert!(h.search_flush().await);
    let queries = ["port", "pangolin", "second", "made"];
    let mut before = Vec::new();
    for q in queries {
        before.push(ids(&search(&h, q).await));
    }
    h.execute(Command::RebuildSearchIndex).await.unwrap();
    // Search answers meanwhile (on whatever is indexed so far), and a second rebuild may come.
    search(&h, "port").await;
    h.execute(Command::RebuildSearchIndex).await.unwrap();
    assert!(h.search_flush().await);
    let (_, state) = search_with(&h, "port", vec![], SearchFilters::default()).await;
    assert_eq!(state, IndexState::Ready);
    for (q, want) in queries.iter().zip(&before) {
        assert_eq!(&ids(&search(&h, q).await), want, "{q}");
    }
    h.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn shutdown_stops_the_indexer_within_the_timeout() {
    let dir = tempfile::tempdir().unwrap();
    let h = harness(&dir.path().join("data"));
    let sid = create(&h, dir.path(), "Stop").await;
    turn(&h, &sid, None, "hello").await;
    assert!(h.search_running());
    let started = Instant::now();
    h.shutdown().await;
    assert!(started.elapsed() <= h.shutdown_timeout() + Duration::from_secs(1));
    assert!(!h.search_running());
}

#[tokio::test(flavor = "multi_thread")]
async fn user_input_never_reaches_fts5_as_syntax() {
    let dir = tempfile::tempdir().unwrap();
    let h = harness(&dir.path().join("data"));
    let sid = create(&h, dir.path(), "Syntax").await;
    turn(&h, &sid, None, "echo-prompt alpha NEAR beta").await;
    assert!(h.search_flush().await);
    for q in ["NEAR(", "\"", "-alpha", "alpha:", "^beta", "*", "alpha OR", "(", "a AND", "{x}", "'"] {
        // Never an error.
        let _ = search(&h, q).await;
    }
    assert!(!search(&h, "alpha NEAR").await.is_empty());
    h.shutdown().await;
}
