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
    AgentInfo, AppSettingKey, Command, CommandResult, EventKind, FrontendManifest, IndexState, SearchFilters, SearchHit, SearchKind, SearchMatch, SearchScope,
    SemanticState, ThreadStart,
};

fn harness(data: &Path) -> Arc<Harness> {
    harness_with(data, None)
}

fn harness_with(data: &Path, embedder: Option<Arc<dyn harness_core::search::Embedder>>) -> Arc<Harness> {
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
    let options = harness_core::host::Options { restore_retries: vec![Duration::from_millis(1); 3], embedder, ..Default::default() };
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
    h.execute(Command::Prompt {
        session_id: sid.into(),
        thread_id,
        text: text.into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    })
    .await
    .unwrap();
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

async fn set_semantic(h: &Harness, on: bool) {
    let value = serde_json::json!({ "semantic": on });
    h.execute(Command::SetAppSetting { key: AppSettingKey::Search, value: Some(value) }).await.unwrap();
}

fn semantic_harness(data: &Path) -> Arc<Harness> {
    let embedder = Arc::new(harness_core::search::FakeEmbedder::new("fake@1"));
    let options = harness_core::host::Options { embedder: Some(embedder), ..Default::default() };
    Harness::with_options(data.to_owned(), vec![], options).unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn the_search_setting_turns_semantic_search_on_and_off() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let h = semantic_harness(&data);
    assert_eq!(h.semantic_state(), SemanticState::Off);
    set_semantic(&h, true).await;
    wait_until("semantic on", Duration::from_secs(10), || matches!(h.semantic_state(), SemanticState::Embedding { .. } | SemanticState::Ready)).await;
    // Downloads stay while it is on.
    let err = h.execute(Command::RemoveSemanticDownloads).await.unwrap_err();
    assert!(err.to_string().contains("turn semantic search off"), "{err}");
    set_semantic(&h, false).await;
    wait_until("semantic off", Duration::from_secs(10), || h.semantic_state() == SemanticState::Off).await;
    assert!(matches!(h.execute(Command::RemoveSemanticDownloads).await.unwrap(), CommandResult::Ok));
    // A cleared setting is off too.
    h.execute(Command::SetAppSetting { key: AppSettingKey::Search, value: None }).await.unwrap();
    assert_eq!(h.semantic_state(), SemanticState::Off);
    set_semantic(&h, true).await;
    h.shutdown().await;
    drop(h);

    // The saved setting turns it on at start.
    let h = semantic_harness(&data);
    wait_until("semantic on at start", Duration::from_secs(10), || matches!(h.semantic_state(), SemanticState::Embedding { .. } | SemanticState::Ready)).await;
    let started = Instant::now();
    h.shutdown().await;
    assert!(started.elapsed() <= h.shutdown_timeout() + Duration::from_secs(1));
}

/// The Settings line polls only while the state is busy: right after a save that turns it on (or
/// Retry), the state must already be busy, never the `Off` or `Failed` from before.
#[tokio::test(flavor = "multi_thread")]
async fn turning_on_and_retry_show_a_busy_state_before_the_save_returns() {
    let dir = tempfile::tempdir().unwrap();
    let embedder = Arc::new(harness_core::search::FakeEmbedder::new("fake@1"));
    embedder.fail.store(true, std::sync::atomic::Ordering::SeqCst);
    let h = harness_with(&dir.path().join("data"), Some(embedder.clone()));
    let sid = create(&h, dir.path(), "Made-up").await;
    turn(&h, &sid, None, "a made-up question about the dev server port").await;
    assert!(h.search_flush().await);
    let busy = |s: &SemanticState| !matches!(s, SemanticState::Off | SemanticState::Failed { .. });
    set_semantic(&h, true).await;
    assert!(busy(&h.semantic_state()), "{:?}", h.semantic_state());
    wait_until("failed", Duration::from_secs(10), || matches!(h.semantic_state(), SemanticState::Failed { .. })).await;
    // Retry: the same save again.
    embedder.fail.store(false, std::sync::atomic::Ordering::SeqCst);
    set_semantic(&h, true).await;
    assert!(busy(&h.semantic_state()), "{:?}", h.semantic_state());
    wait_until("ready after retry", Duration::from_secs(10), || h.semantic_state() == SemanticState::Ready).await;
    // A save that keeps it on changes nothing.
    set_semantic(&h, true).await;
    assert_eq!(h.semantic_state(), SemanticState::Ready);
    h.shutdown().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_build_without_a_helper_fails_with_a_clear_message_and_a_save_retries() {
    if std::env::var_os(harness_core::search::install::HELPER_ENV).is_some() || harness_core::search::install::Pins::current().helper_is_pinned() {
        return; // A local or release helper would really be installed.
    }
    let dir = tempfile::tempdir().unwrap();
    let h = Harness::with_options(dir.path().join("data"), vec![], Default::default()).unwrap();
    set_semantic(&h, true).await;
    let failed = SemanticState::Failed { error: harness_core::search::install::NO_HELPER.into() };
    wait_until("failed", Duration::from_secs(10), || h.semantic_state() == failed).await;
    set_semantic(&h, false).await;
    wait_until("off", Duration::from_secs(10), || h.semantic_state() == SemanticState::Off).await;
    set_semantic(&h, true).await;
    wait_until("failed again", Duration::from_secs(10), || h.semantic_state() == failed).await;
    h.shutdown().await;
}

/// End to end with the real helper and model: `cargo build --release -p harness-embed`, then
/// `HARNESS_EMBED_HELPER=$PWD/target/release/harness-embed HARNESS_EMBED_MODEL=<dir with the
/// bge-small-en-v1.5 files> cargo test -p harness-core --test search real_semantic -- --ignored --nocapture`.
/// The model is copied into the data dir first, so nothing is downloaded.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs the real helper and model"]
async fn real_semantic_search_end_to_end() {
    let model = std::path::PathBuf::from(std::env::var_os("HARNESS_EMBED_MODEL").expect("HARNESS_EMBED_MODEL"));
    assert!(std::env::var_os("HARNESS_EMBED_HELPER").is_some(), "HARNESS_EMBED_HELPER");
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let seeded = harness_core::search::install::model_dir(&data, harness_core::search::install::MODEL_ID);
    std::fs::create_dir_all(&seeded).unwrap();
    for f in ["model.safetensors", "tokenizer.json", "config.json"] {
        std::fs::copy(model.join(f), seeded.join(f)).unwrap();
    }
    let h = harness(&data);
    let docs = [
        ("Dev setup", "The dev server listens on port 5173 unless you set PORT in .env.local."),
        ("Release", "Run the release workflow from main; it tags the commit and uploads the universal build."),
        ("Parser", "Add a unit test for the markdown parser that splits headings into sections."),
        ("Lunch", "The bakery around the corner sells good sourdough bread on Fridays."),
        ("Keys", "Rotate the API keys in the vault every ninety days and update the CI secrets."),
    ];
    for (title, text) in docs {
        let sid = create(&h, dir.path(), title).await;
        turn(&h, &sid, None, text).await;
    }
    assert!(h.search_flush().await);
    let started = Instant::now();
    set_semantic(&h, true).await;
    wait_until("embedded", Duration::from_secs(60), || h.semantic_state() == harness_core::api::SemanticState::Ready).await;
    println!("on and embedded in {:?}", started.elapsed());
    for q in ["which port does the dev server use", "rotate credentials", "bread"] {
        let t = Instant::now();
        let CommandResult::SearchResults { hits, semantic, .. } =
            h.execute(Command::Search { query: q.into(), scopes: vec![], filters: SearchFilters::default(), limit: None, semantic: true }).await.unwrap()
        else {
            panic!()
        };
        println!("{q:?} in {:?} ({semantic:?}):", t.elapsed());
        for hit in hits {
            println!("  {:?} {:?} {:?}: {}", hit.r#match, hit.kind, hit.title, hit.snippet);
        }
    }
    h.shutdown().await;
}
