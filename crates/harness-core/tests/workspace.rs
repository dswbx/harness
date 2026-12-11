//! Workspaces and git Primitives against temp repositories and the scripted `fake-agent`.
#![allow(clippy::unwrap_used, reason = "tests fail loudly")]

mod common;
use common::fake_agent_bin;
use std::path::{Path, PathBuf};
use std::process::Command as Proc;
use std::sync::Arc;
use std::time::Duration;

use harness_core::Harness;
use harness_core::api::{AgentInfo, BranchPrefix, Command, CommandResult, Event, EventKind, FrontendManifest, SessionSummary};

fn harness(data: &Path) -> Arc<Harness> {
    let args = vec!["--resume".to_owned()];
    let agent = AgentInfo {
        id: "fake".into(),
        name: "Fake".into(),
        command: fake_agent_bin().display().to_string(),
        args,
        env: Default::default(),
        source: Default::default(),
        version: None,
        icon: None,
        install: Default::default(),
    };
    let h = Harness::with_agents(data.to_owned(), vec![agent]).unwrap();
    h.register_frontend(FrontendManifest { id: "chat".into(), name: "C".into(), version: "0".into(), instructions: None, frontend_tools: vec![] });
    h
}

fn sh(dir: &Path, args: &[&str]) -> String {
    let out = Proc::new("git").args(args).current_dir(dir).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_owned()
}

/// A repo on `main` with one commit, plus the Harness data dir.
fn repo() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let repo = dir.path().join("proj");
    std::fs::create_dir_all(&repo).unwrap();
    sh(&repo, &["init", "-q", "-b", "main"]);
    sh(&repo, &["config", "user.email", "t@example.com"]);
    sh(&repo, &["config", "user.name", "T"]);
    sh(&repo, &["config", "commit.gpgsign", "false"]);
    std::fs::write(repo.join("README.md"), "hi\n").unwrap();
    sh(&repo, &["add", "."]);
    sh(&repo, &["commit", "-q", "-m", "init"]);
    let data = dir.path().join("data");
    (dir, repo.canonicalize().unwrap(), data)
}

async fn create(h: &Harness, folder: &Path, branch: Option<&str>, worktree: bool) -> Result<String, String> {
    match h
        .execute(Command::CreateSession {
            folder: folder.display().to_string(),
            agent_id: "fake".into(),
            frontend_id: "chat".into(),
            title: Some("Fix the parser!".into()),
            branch: branch.map(Into::into),
            worktree,
            new_branch: None,
            pr: None,
            mcp_servers: vec![],
            task: None,
            account_id: None,
        })
        .await
        .map_err(|e| e.message)?
    {
        CommandResult::SessionCreated { session_id } => Ok(session_id),
        r => panic!("{r:?}"),
    }
}

fn events(h: &Harness, sid: &str) -> Vec<Event> {
    h.session_events(sid).unwrap()
}

async fn turn(h: &Harness, sid: &str, text: &str) {
    let before = events(h, sid).len();
    h.execute(Command::Prompt {
        session_id: sid.into(),
        thread_id: None,
        text: text.into(),
        attachments: vec![],
        comment_ids: vec![],
        voice_recording_ids: vec![],
        voice_excluded: vec![],
    })
    .await
    .unwrap();
    for _ in 0..400 {
        if events(h, sid)[before..].iter().any(|e| matches!(e.kind, EventKind::TurnEnded { .. })) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("turn did not end");
}

async fn summary(h: &Harness, sid: &str) -> Option<SessionSummary> {
    let CommandResult::Sessions { sessions } = h.execute(Command::ListSessions).await.unwrap() else { panic!() };
    sessions.into_iter().find(|s| s.id == sid)
}

#[tokio::test(flavor = "multi_thread")]
async fn worktree_session_lifecycle() {
    let (_dir, repo, data) = repo();
    let h = harness(&data);
    let CommandResult::Branches { branches } = h.execute(Command::ListBranches { folder: repo.display().to_string() }).await.unwrap() else { panic!() };
    let names = branches.branches.iter().map(|b| b.name.as_str()).collect::<Vec<_>>();
    assert_eq!((branches.current.as_deref(), names), (Some("main"), vec!["main"]));

    let sid = create(&h, &repo, None, true).await.unwrap();
    let s = summary(&h, &sid).await.unwrap();
    let branch = s.workspace.worktree_branch.clone().unwrap();
    assert_eq!(branch, format!("harness/{}", &sid[sid.len() - 6..]));
    assert_eq!(s.workspace.base_branch.as_deref(), Some("main"));
    let wt = PathBuf::from(&s.folder);
    // By default in the repository's `.harness` folder, kept out of its status.
    assert!(wt.starts_with(repo.join(".harness")), "{}", wt.display());
    assert_eq!(s.workspace.source_folder, repo.display().to_string());
    assert_eq!(sh(&repo, &["status", "--porcelain"]), "");
    assert_eq!(sh(&wt, &["branch", "--show-current"]), branch);

    // A Turn that edits a file reports it.
    turn(&h, &sid, "write something").await;
    let changed = events(&h, &sid).into_iter().find_map(|e| match e.kind {
        EventKind::WorkspaceChanged { files, .. } => Some(files),
        _ => None,
    });
    let changed = changed.expect("WorkspaceChanged");
    assert_eq!((changed[0].path.as_str(), changed[0].status.as_str(), changed[0].additions), ("fake.txt", "A", Some(1)));
    assert!(!repo.join("fake.txt").exists(), "the user's checkout is untouched");

    let CommandResult::GitStatus { status } = h.execute(Command::GitStatus { session_id: sid.clone() }).await.unwrap() else { panic!() };
    assert_eq!(status.files.iter().map(|f| (f.path.as_str(), f.status.as_str())).collect::<Vec<_>>(), vec![("fake.txt", "?")]);
    let CommandResult::Diff { diff } = h.execute(Command::GitDiff { session_id: sid.clone(), from: None, to: None }).await.unwrap() else { panic!() };
    assert!(diff.patch.contains("+hello"), "{}", diff.patch);
    assert_eq!(sh(&wt, &["status", "--porcelain"]), "?? fake.txt", "diffing leaves the index alone");

    let delete = |force| Command::DeleteSession { session_id: sid.clone(), force };
    let err = h.execute(delete(false)).await.unwrap_err();
    assert!(err.message.contains("uncommitted"), "{err}");

    // Archive: WIP commit, Worktree removed, branch kept.
    h.execute(Command::ArchiveSession { session_id: sid.clone() }).await.unwrap();
    assert!(!wt.exists());
    assert!(summary(&h, &sid).await.unwrap().archived);
    assert_eq!(sh(&repo, &["log", "-1", "--format=%s", &branch]), "WIP (archived by Harness)");
    assert!(
        h.execute(Command::Prompt {
            session_id: sid.clone(),
            thread_id: None,
            text: "hi".into(),
            attachments: vec![],
            comment_ids: vec![],
            voice_recording_ids: vec![],
            voice_excluded: vec![]
        })
        .await
        .is_err()
    );
    let err = h.execute(delete(false)).await.unwrap_err();
    assert!(err.message.contains("1 commit(s) not on main"), "{err}");

    // Unarchive restores the Worktree; commit from the Harness.
    h.execute(Command::UnarchiveSession { session_id: sid.clone() }).await.unwrap();
    assert_eq!(std::fs::read_to_string(wt.join("fake.txt")).unwrap(), "hello\n");
    turn(&h, &sid, "write more").await;
    let CommandResult::Committed { commit } = h.execute(Command::GitCommit { session_id: sid.clone(), message: "Add fake".into() }).await.unwrap() else {
        panic!()
    };
    assert_eq!(sh(&wt, &["rev-parse", "HEAD"]), commit);
    let CommandResult::GitLog { commits } = h.execute(Command::GitLog { session_id: sid.clone() }).await.unwrap() else { panic!() };
    // Newest first: ours, then the archive WIP commit; never the base's "init".
    assert_eq!(commits.iter().map(|c| c.subject.as_str()).collect::<Vec<_>>(), vec!["Add fake", "WIP (archived by Harness)"]);
    assert_eq!((commits[0].sha.as_str(), commits[0].subject.as_str()), (commit.as_str(), "Add fake"));
    assert!(commits[0].time > 0 && !commits[0].short.is_empty() && !commits[0].author.is_empty());
    assert!(events(&h, &sid).iter().any(|e| matches!(&e.kind, EventKind::GitCommitted { message, .. } if message == "Add fake")));

    h.execute(delete(true)).await.unwrap();
    assert!(!wt.exists());
    assert_eq!(sh(&repo, &["branch", "--list", &branch]), "");
    assert!(summary(&h, &sid).await.is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn plain_folder_checks_out_the_branch_unless_dirty() {
    let (_dir, repo, data) = repo();
    let h = harness(&data);
    sh(&repo, &["branch", "feature"]);
    let sid = create(&h, &repo, Some("feature"), false).await.unwrap();
    assert_eq!(sh(&repo, &["branch", "--show-current"]), "feature");
    assert_eq!(summary(&h, &sid).await.unwrap().workspace.worktree_branch, None);

    std::fs::write(repo.join("README.md"), "changed\n").unwrap();
    let err = create(&h, &repo, Some("main"), false).await.unwrap_err();
    assert!(err.contains("uncommitted changes"), "{err}");
    assert_eq!(sh(&repo, &["branch", "--show-current"]), "feature");
}

#[tokio::test(flavor = "multi_thread")]
async fn worktree_from_a_chosen_base_and_push_to_origin() {
    let (dir, repo, data) = repo();
    let remote = dir.path().join("remote.git");
    sh(dir.path(), &["init", "-q", "--bare", remote.to_str().unwrap()]);
    sh(&repo, &["remote", "add", "origin", remote.to_str().unwrap()]);
    sh(&repo, &["checkout", "-q", "-b", "develop"]);
    std::fs::write(repo.join("dev.txt"), "d\n").unwrap();
    sh(&repo, &["add", "."]);
    sh(&repo, &["commit", "-q", "-m", "dev"]);
    sh(&repo, &["checkout", "-q", "main"]);

    let h = harness(&data);
    let sid = create(&h, &repo, Some("develop"), true).await.unwrap();
    let s = summary(&h, &sid).await.unwrap();
    assert_eq!(s.workspace.base_branch.as_deref(), Some("develop"));
    assert!(Path::new(&s.folder).join("dev.txt").exists());

    turn(&h, &sid, "write").await;
    h.execute(Command::GitCommit { session_id: sid.clone(), message: "x".into() }).await.unwrap();
    h.execute(Command::GitPush { session_id: sid.clone() }).await.unwrap();
    let branch = s.workspace.worktree_branch.unwrap();
    assert_eq!(sh(&remote, &["branch", "--list", &branch]).trim_start_matches("* "), branch);
    let CommandResult::GitStatus { status } = h.execute(Command::GitStatus { session_id: sid.clone() }).await.unwrap() else { panic!() };
    assert_eq!((status.ahead, status.upstream.as_deref()), (0, Some(format!("origin/{branch}").as_str())));
}

#[tokio::test(flavor = "multi_thread")]
async fn non_repo_folder_works_without_git() {
    let dir = tempfile::tempdir().unwrap();
    let h = harness(&dir.path().join("data"));
    let plain = dir.path().join("plain");
    std::fs::create_dir_all(&plain).unwrap();
    assert!(create(&h, &plain, None, true).await.unwrap_err().contains("not in a git repository"));
    let sid = create(&h, &plain, None, false).await.unwrap();
    turn(&h, &sid, "write").await;
    assert!(!events(&h, &sid).iter().any(|e| matches!(e.kind, EventKind::WorkspaceChanged { .. })));
    assert!(h.execute(Command::GitStatus { session_id: sid.clone() }).await.is_err());
    h.execute(Command::ArchiveSession { session_id: sid.clone() }).await.unwrap();
    h.execute(Command::DeleteSession { session_id: sid.clone(), force: false }).await.unwrap();
}

#[tokio::test]
async fn git_log_without_worktree() {
    let (_dir, repo, data) = repo();
    let commit = |msg: &str| {
        std::fs::write(repo.join("f.txt"), msg).unwrap();
        sh(&repo, &["add", "."]);
        sh(&repo, &["commit", "-q", "-m", msg]);
    };
    let log = |h: Arc<Harness>, sid: String| async move {
        let CommandResult::GitLog { commits } = h.execute(Command::GitLog { session_id: sid }).await.unwrap() else { panic!() };
        commits.into_iter().map(|c| c.subject).collect::<Vec<_>>()
    };
    sh(&repo, &["checkout", "-q", "-b", "feat"]);
    commit("a");
    commit("b");
    let h = harness(&data);
    let sid = create(&h, &repo, None, false).await.unwrap();
    // On a branch: everything since it forked from main.
    assert_eq!(log(h.clone(), sid.clone()).await, ["b", "a"]);

    // On main without an upstream: nothing.
    sh(&repo, &["checkout", "-q", "main"]);
    commit("c");
    assert!(log(h.clone(), sid.clone()).await.is_empty());

    // On main with an upstream: only unpushed commits.
    sh(&repo, &["remote", "add", "origin", "."]);
    sh(&repo, &["update-ref", "refs/remotes/origin/main", "HEAD"]);
    sh(&repo, &["branch", "-q", "-u", "origin/main"]);
    commit("d");
    assert_eq!(log(h.clone(), sid.clone()).await, ["d"]);
}

async fn folder_diff(h: &Harness, folder: &Path) -> harness_core::api::Diff {
    let cmd = Command::FolderGitDiff { folder: folder.display().to_string(), from: None, to: None };
    let CommandResult::Diff { diff } = h.execute(cmd).await.unwrap() else { panic!() };
    diff
}

#[tokio::test(flavor = "multi_thread")]
async fn folder_git_matches_the_session_and_reads_files() {
    let (_dir, repo, data) = repo();
    sh(&repo, &["checkout", "-q", "-b", "feat"]);
    std::fs::create_dir_all(repo.join("sub")).unwrap();
    std::fs::write(repo.join("sub/a.txt"), "a\n").unwrap();
    sh(&repo, &["add", "."]);
    sh(&repo, &["commit", "-q", "-m", "add a"]);
    std::fs::write(repo.join("README.md"), "changed\n").unwrap();
    std::fs::write(repo.join("new.txt"), "untracked\n").unwrap();
    let h = harness(&data);

    // Uncommitted and untracked files count; a subfolder shows the whole repository.
    let diff = folder_diff(&h, &repo.join("sub")).await;
    let mut paths: Vec<_> = diff.files.iter().map(|f| f.path.as_str()).collect();
    paths.sort_unstable();
    assert_eq!(paths, ["README.md", "new.txt", "sub/a.txt"]);

    // Same result as a Session's GitDiff on the same folder.
    let sid = create(&h, &repo, None, false).await.unwrap();
    let CommandResult::Diff { diff: session } = h.execute(Command::GitDiff { session_id: sid, from: None, to: None }).await.unwrap() else { panic!() };
    assert_eq!((session.from, session.to, session.patch), (diff.from.clone(), diff.to.clone(), diff.patch));

    let folder = repo.display().to_string();
    let CommandResult::GitLog { commits } = h.execute(Command::FolderGitLog { folder: folder.clone() }).await.unwrap() else { panic!() };
    assert_eq!(commits.iter().map(|c| c.subject.as_str()).collect::<Vec<_>>(), ["add a"]);
    let show = |rev: String, path: &str| Command::FolderGitShowFile { folder: folder.clone(), rev, path: path.into() };
    let CommandResult::FileContent { content } = h.execute(show(diff.from, "README.md")).await.unwrap() else { panic!() };
    assert_eq!(content, "hi\n");
    let CommandResult::FileContent { content } = h.execute(show(diff.to, "new.txt")).await.unwrap() else { panic!() };
    assert_eq!(content, "untracked\n");
}

#[tokio::test]
async fn folder_git_refuses_relative_missing_and_non_git_folders() {
    let (dir, _repo, data) = repo();
    let h = harness(&data);
    let plain = dir.path().join("plain");
    std::fs::create_dir_all(&plain).unwrap();
    let err = |folder: String| {
        let h = h.clone();
        async move { h.execute(Command::FolderGitLog { folder }).await.unwrap_err().message }
    };
    assert!(err("proj".into()).await.contains("not an absolute path"));
    assert!(err(dir.path().join("missing").display().to_string()).await.contains("missing"));
    assert!(err(plain.display().to_string()).await.contains("not in a git repository"));
}

async fn branches(h: &Harness, folder: &Path) -> harness_core::api::Branches {
    let CommandResult::Branches { branches } = h.execute(Command::ListBranches { folder: folder.display().to_string() }).await.unwrap() else { panic!() };
    branches
}

async fn create_new_branch(h: &Harness, folder: &Path, base: Option<&str>, new_branch: &str, worktree: bool) -> Result<String, String> {
    match h
        .execute(Command::CreateSession {
            folder: folder.display().to_string(),
            agent_id: "fake".into(),
            frontend_id: "chat".into(),
            title: None,
            branch: base.map(Into::into),
            worktree,
            new_branch: Some(new_branch.into()),
            pr: None,
            mcp_servers: vec![],
            task: None,
            account_id: None,
        })
        .await
        .map_err(|e| e.message)?
    {
        CommandResult::SessionCreated { session_id } => Ok(session_id),
        r => panic!("{r:?}"),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn branch_list_has_tracking_worktree_and_remote_only_branches() {
    let (dir, repo, data) = repo();
    let remote = dir.path().join("remote.git");
    sh(dir.path(), &["init", "-q", "--bare", remote.to_str().unwrap()]);
    sh(&repo, &["remote", "add", "origin", remote.to_str().unwrap()]);
    sh(&repo, &["push", "-q", "-u", "origin", "main"]);
    sh(&repo, &["push", "-q", "origin", "main:only-remote"]);
    sh(&repo, &["fetch", "-q", "origin"]);
    std::fs::write(repo.join("a.txt"), "a\n").unwrap();
    sh(&repo, &["add", "."]);
    sh(&repo, &["commit", "-q", "-m", "local"]);

    let h = harness(&data);
    let sid = create(&h, &repo, None, true).await.unwrap();
    let wt_branch = summary(&h, &sid).await.unwrap().workspace.worktree_branch.unwrap();

    let b = branches(&h, &repo).await;
    let main = b.branches.iter().find(|x| x.name == "main").unwrap();
    assert_eq!((main.ahead, main.behind, main.worktree), (1, 0, false));
    assert!(main.time > 0);
    assert!(b.branches.iter().find(|x| x.name == wt_branch).unwrap().worktree, "checked out in the Session's Worktree");
    assert_eq!(b.remote.iter().map(|x| x.name.as_str()).collect::<Vec<_>>(), vec!["origin/only-remote"]);

    assert_eq!(b.default_branch.as_deref(), Some("main"));
    sh(&repo, &["remote", "set-head", "origin", "only-remote"]);
    assert_eq!(branches(&h, &repo).await.default_branch.as_deref(), Some("origin/only-remote"));
    sh(&repo, &["remote", "set-head", "origin", "main"]);
    assert_eq!(branches(&h, &repo).await.default_branch.as_deref(), Some("main"));
}

#[tokio::test(flavor = "multi_thread")]
async fn branch_list_marks_archived_session_branches() {
    let (_dir, repo, data) = repo();
    let h = harness(&data);
    let sid = create(&h, &repo, None, true).await.unwrap();
    let branch = summary(&h, &sid).await.unwrap().workspace.worktree_branch.unwrap();
    let state = |b: &harness_core::api::Branches| {
        let x = b.branches.iter().find(|x| x.name == branch).unwrap();
        (x.worktree, x.archived)
    };

    assert_eq!(state(&branches(&h, &repo).await), (true, false));
    h.execute(Command::ArchiveSession { session_id: sid.clone() }).await.unwrap();
    assert_eq!(state(&branches(&h, &repo).await), (false, true));
    h.execute(Command::UnarchiveSession { session_id: sid.clone() }).await.unwrap();
    assert_eq!(state(&branches(&h, &repo).await), (true, false));
}

#[tokio::test(flavor = "multi_thread")]
async fn new_branch_in_the_folder_or_as_the_worktree_branch() {
    let (_dir, repo, data) = repo();
    let h = harness(&data);

    let sid = create_new_branch(&h, &repo, None, "feat/wt", true).await.unwrap();
    let s = summary(&h, &sid).await.unwrap();
    assert_eq!((s.workspace.worktree_branch.as_deref(), s.workspace.base_branch.as_deref()), (Some("feat/wt"), Some("main")));
    assert_eq!(sh(Path::new(&s.folder), &["branch", "--show-current"]), "feat/wt");

    create_new_branch(&h, &repo, Some("main"), "feat/here", false).await.unwrap();
    assert_eq!(sh(&repo, &["branch", "--show-current"]), "feat/here");

    let err = create_new_branch(&h, &repo, None, "bad name", false).await.unwrap_err();
    assert!(err.contains("not a valid branch name"), "{err}");
}

#[tokio::test]
async fn diff_base_finds_a_prs_base_locally_or_on_origin() {
    let (_dir, repo, _data) = repo();
    let commit = |msg: &str| {
        std::fs::write(repo.join("f.txt"), msg).unwrap();
        sh(&repo, &["add", "."]);
        sh(&repo, &["commit", "-q", "-m", msg]);
        sh(&repo, &["rev-parse", "HEAD"])
    };
    let base = |b: &'static str| {
        let repo = repo.clone();
        async move { harness_core::git::diff_base(&repo, Some(b)).await.unwrap() }
    };
    // Base only on origin (no local branch): its fork point, not HEAD.
    let fork = commit("dev");
    sh(&repo, &["update-ref", "refs/remotes/origin/dev", "HEAD"]);
    sh(&repo, &["checkout", "-q", "-b", "pr"]);
    commit("pr1");
    assert_eq!(base("dev").await, fork);

    // Local main stale, origin/main ahead and the PR forked from it: origin's fork point.
    sh(&repo, &["checkout", "-q", "main"]);
    let main0 = sh(&repo, &["rev-parse", "HEAD"]);
    let fork = commit("upstream");
    sh(&repo, &["update-ref", "refs/remotes/origin/main", "HEAD"]);
    sh(&repo, &["reset", "-q", "--hard", &main0]);
    sh(&repo, &["checkout", "-q", "-b", "pr2", &fork]);
    commit("pr2");
    assert_eq!(base("main").await, fork);

    // Local main ahead of origin (unpushed) and the branch forked from it: local fork point.
    sh(&repo, &["checkout", "-q", "main"]);
    sh(&repo, &["reset", "-q", "--hard", &fork]);
    let local = commit("local");
    sh(&repo, &["checkout", "-q", "-b", "feat"]);
    commit("feat");
    assert_eq!(base("main").await, local);

    // Base on another remote, never fetched (a PR into a release branch): fetched, its fork point; not main's.
    let up = repo.parent().unwrap().join("upstream");
    sh(repo.parent().unwrap(), &["clone", "-q", repo.to_str().unwrap(), up.to_str().unwrap()]);
    sh(&up, &["checkout", "-q", "-b", "release/1", &local]);
    std::fs::write(up.join("r.txt"), "r").unwrap();
    sh(&up, &["add", "."]);
    sh(&up, &["-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "-m", "release"]);
    let release = sh(&up, &["rev-parse", "HEAD"]);
    sh(&repo, &["remote", "add", "upstream", up.to_str().unwrap()]);
    sh(&repo, &["fetch", "-q", "upstream", &release]);
    sh(&repo, &["checkout", "-q", "-b", "pr3", &release]);
    commit("pr3");
    assert_eq!(base("release/1").await, release);
    assert_eq!(sh(&repo, &["rev-parse", "refs/remotes/upstream/release/1"]), release);
}

#[tokio::test(flavor = "multi_thread")]
async fn worktree_dir_setting() {
    let (dir, repo, data) = repo();
    let h = harness(&data);
    let CommandResult::WorktreeDir { dir: d } = h.execute(Command::GetWorktreeDir).await.unwrap() else { panic!() };
    assert_eq!(d, ".harness");
    let abs = dir.path().join("wts");
    h.execute(Command::SetWorktreeDir { dir: Some(abs.display().to_string()) }).await.unwrap();
    let sid = create(&h, &repo, None, true).await.unwrap();
    let s = summary(&h, &sid).await.unwrap();
    assert!(PathBuf::from(&s.folder).starts_with(&abs), "{}", s.folder);
    assert_eq!(s.workspace.source_folder, repo.display().to_string());
    h.execute(Command::SetWorktreeDir { dir: None }).await.unwrap();
    let CommandResult::WorktreeDir { dir: d } = h.execute(Command::GetWorktreeDir).await.unwrap() else { panic!() };
    assert_eq!(d, ".harness");
}

#[tokio::test(flavor = "multi_thread")]
async fn branch_prefix_setting_names_new_worktree_branches() {
    let (_dir, repo, data) = repo();
    let h = harness(&data);
    let branch = |sid: String| {
        let h = &h;
        async move { summary(h, &sid).await.unwrap().workspace.worktree_branch.unwrap() }
    };
    let CommandResult::BranchPrefix { prefix, resolved } = h.execute(Command::GetBranchPrefix).await.unwrap() else { panic!() };
    assert_eq!((prefix, resolved.as_str()), (BranchPrefix::Harness, "harness"));
    assert!(branch(create(&h, &repo, None, true).await.unwrap()).await.starts_with("harness/"));
    h.execute(Command::SetBranchPrefix { prefix: Some(BranchPrefix::Custom { prefix: "me/wip/".into() }) }).await.unwrap();
    let sid = create(&h, &repo, None, true).await.unwrap();
    assert_eq!(branch(sid.clone()).await, format!("me/wip/{}", &sid[sid.len() - 6..]));
    h.execute(Command::SetBranchPrefix { prefix: Some(BranchPrefix::Custom { prefix: "".into() }) }).await.unwrap();
    let b = branch(create(&h, &repo, None, true).await.unwrap()).await;
    assert!(!b.contains('/') && b.contains('-'), "{b}");
    assert!(h.execute(Command::SetBranchPrefix { prefix: Some(BranchPrefix::Custom { prefix: "a b".into() }) }).await.is_err());
}

#[tokio::test]
async fn frontend_paths_resolve_links_and_stay_below_the_frontend_dir() {
    let (dir, repo, data) = repo();
    let h = harness(&data);
    let sid = create(&h, &repo, None, false).await.unwrap();
    let fe = data.join("sessions").join(&sid).join("frontend");
    let outside = dir.path().join("elsewhere");
    std::fs::create_dir_all(fe.join("sub")).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::write(fe.join("sub/in.txt"), "in").unwrap();
    std::fs::write(outside.join("o.txt"), "out").unwrap();
    std::os::unix::fs::symlink(fe.join("sub"), fe.join("inner")).unwrap();
    std::os::unix::fs::symlink(&outside, fe.join("out")).unwrap();
    std::os::unix::fs::symlink(outside.join("o.txt"), fe.join("a_link_that_leaves.txt")).unwrap();

    let read = |p: &str| h.execute(Command::FrontendRead { session_id: sid.clone(), path: p.into() });
    let write = |p: &str| h.execute(Command::FrontendWrite { session_id: sid.clone(), path: p.into(), content: "w".into(), base_hash: None });
    assert!(read("sub/in.txt").await.is_ok());
    assert!(read("inner/in.txt").await.is_ok(), "a link that stays inside");
    assert!(write("inner/new.txt").await.is_ok());
    assert!(write("fresh/dir/new.txt").await.is_ok());
    assert!(read("a_link_that_leaves.txt").await.is_err());
    assert!(read("out/o.txt").await.is_err());
    assert!(write("out/missing.txt").await.is_err(), "missing leaf under a link that leaves");
    assert!(!outside.join("missing.txt").exists());
    assert!(read("../state.json").await.is_err());

    // `frontend/` itself must be a plain directory of the Session.
    let elsewhere = dir.path().join("elsewhere2");
    std::fs::create_dir_all(&elsewhere).unwrap();
    std::fs::write(elsewhere.join("s.txt"), "s").unwrap();
    std::fs::remove_dir_all(&fe).unwrap();
    std::os::unix::fs::symlink(&elsewhere, &fe).unwrap();
    assert!(read("s.txt").await.is_err());
    assert!(write("new.txt").await.is_err());
    assert!(!elsewhere.join("new.txt").exists());
}

#[tokio::test]
async fn frontend_list_does_not_follow_links() {
    let (_dir, repo, data) = repo();
    let h = harness(&data);
    let sid = create(&h, &repo, None, false).await.unwrap();
    let fe = data.join("sessions").join(&sid).join("frontend");
    std::fs::create_dir_all(fe.join("a")).unwrap();
    std::fs::write(fe.join("a/f.txt"), "x").unwrap();
    // A cycle: every walk that follows links would never end.
    std::os::unix::fs::symlink(&fe, fe.join("a/back")).unwrap();
    std::os::unix::fs::symlink(fe.join("a"), fe.join("a2")).unwrap();
    let CommandResult::Files { files } = h.execute(Command::FrontendList { session_id: sid.clone(), dir: String::new() }).await.unwrap() else { panic!() };
    assert_eq!(files, vec!["a/back", "a/f.txt", "a2"]);
}

#[tokio::test]
async fn frontend_write_checks_base_hash() {
    use harness_core::api::ErrorCode;
    let (_dir, repo, data) = repo();
    let h = harness(&data);
    let sid = create(&h, &repo, None, false).await.unwrap();
    let read = || h.execute(Command::FrontendRead { session_id: sid.clone(), path: "canvas.json".into() });
    let write = |content: &str, base_hash: Option<&str>| {
        h.execute(Command::FrontendWrite { session_id: sid.clone(), path: "canvas.json".into(), content: content.into(), base_hash: base_hash.map(Into::into) })
    };
    let hash_of = |r: CommandResult| match r {
        CommandResult::FileHash { hash } => hash,
        CommandResult::FrontendFile { hash, .. } => hash,
        other => panic!("{other:?}"),
    };

    // A missing file reads as no content and an empty hash; "" as base expects it to be missing.
    let CommandResult::FrontendFile { content, hash, .. } = read().await.unwrap() else { panic!() };
    assert_eq!((content, hash.as_str()), (None, ""));
    let h1 = hash_of(write("one", Some("")).await.unwrap());
    assert_eq!(h1.len(), 64);
    let CommandResult::FrontendFile { content, hash, .. } = read().await.unwrap() else { panic!() };
    assert_eq!((content.as_deref(), hash.as_str()), (Some("one"), h1.as_str()));

    // A matching hash is accepted; a stale one is refused and the file keeps the newer content.
    let h2 = hash_of(write("two", Some(&h1)).await.unwrap());
    let e = write("three", Some(&h1)).await.unwrap_err();
    assert_eq!(e.code, ErrorCode::Conflict, "{e}");
    assert_eq!(hash_of(read().await.unwrap()), h2);
    let e = write("again", Some("")).await.unwrap_err();
    assert_eq!(e.code, ErrorCode::Conflict, "an existing file is not missing");

    // Without a base hash the write always wins.
    let h3 = hash_of(write("four", None).await.unwrap());
    let CommandResult::FrontendFile { content, hash, .. } = read().await.unwrap() else { panic!() };
    assert_eq!((content.as_deref(), hash), (Some("four"), h3));
    assert!(h.execute(Command::FrontendRead { session_id: sid.clone(), path: "../session.json".into() }).await.is_err());
}

#[tokio::test]
async fn panel_source_write_checks_name_and_base_hash() {
    use harness_core::api::ErrorCode;
    let (_dir, repo, data) = repo();
    let h = harness(&data);
    let sid = create(&h, &repo, None, false).await.unwrap();
    let write = |name: &str, content: &str, base_hash: Option<&str>| {
        h.execute(Command::PanelSourceWrite { session_id: sid.clone(), name: name.into(), content: content.into(), base_hash: base_hash.map(Into::into) })
    };
    let hash_of = |r: CommandResult| match r {
        CommandResult::FileHash { hash } => hash,
        CommandResult::PanelSource { hash, .. } => hash,
        other => panic!("{other:?}"),
    };

    // "" as base: the file must not exist; a new subfolder is made.
    let h1 = hash_of(write("canvas/note-a.md", "# One", Some("")).await.unwrap());
    let panels = data.join("sessions").join(&sid).join("panels");
    assert_eq!(std::fs::read_to_string(panels.join("canvas/note-a.md")).unwrap(), "# One");
    let read = h.execute(Command::PanelSourceRead { session_id: sid.clone(), name: "canvas/note-a.md".into() }).await.unwrap();
    assert_eq!(hash_of(read), h1);
    let e = write("canvas/note-a.md", "again", Some("")).await.unwrap_err();
    assert_eq!(e.code, ErrorCode::Conflict, "an existing file is not missing");

    // A stale hash is refused and the file keeps the newer content (e.g. the Agent's edit).
    std::fs::write(panels.join("canvas/note-a.md"), "# Agent").unwrap();
    let e = write("canvas/note-a.md", "# Mine", Some(&h1)).await.unwrap_err();
    assert_eq!(e.code, ErrorCode::Conflict, "{e}");
    assert_eq!(std::fs::read_to_string(panels.join("canvas/note-a.md")).unwrap(), "# Agent");
    hash_of(write("canvas/note-a.md", "# Mine", None).await.unwrap());

    // Names stay inside panels/ and are source files.
    assert!(write("../session.json", "{}", None).await.is_err());
    assert!(write("/tmp/x.md", "x", None).await.is_err());
    assert!(write("note.txt", "x", None).await.is_err());
}

#[tokio::test]
async fn frontend_files_are_added_read_and_opened_only_from_their_folder() {
    use base64::Engine;
    use harness_core::api::{AttachmentInput, ErrorCode};
    let (_dir, repo, data) = repo();
    let h = harness(&data);
    let sid = create(&h, &repo, None, false).await.unwrap();
    let fe = data.join("sessions").join(&sid).join("frontend");
    let png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\x01\x40\0\0\0\xf0\x08\x06\0\0\0";
    let input = || AttachmentInput::Data { name: "shot.png".into(), mime: "image/png".into(), data: base64::engine::general_purpose::STANDARD.encode(png) };
    let add = |dir: &str| h.execute(Command::FrontendAddFiles { session_id: sid.clone(), dir: dir.into(), files: vec![input()] });
    // The canvas adds to `canvas/files`: the paths in its existing documents stay the same.
    let CommandResult::AddedFiles { files } = add("canvas/files").await.unwrap() else { panic!() };
    assert_eq!((files[0].path.as_str(), files[0].natural_w, files[0].natural_h), ("canvas/files/shot.png", Some(320), Some(240)));
    let CommandResult::Attachment { mime, .. } = h.execute(Command::FrontendReadImage { session_id: sid.clone(), path: files[0].path.clone() }).await.unwrap()
    else {
        panic!()
    };
    assert_eq!(mime, "image/png");
    let CommandResult::AddedFiles { files } = add("/other/").await.unwrap() else { panic!() };
    assert_eq!(files[0].path, "other/shot.png", "any folder of its own");
    for bad in ["", ".", "../x", "tools", "files/x", "/"] {
        let e = add(bad).await.unwrap_err();
        assert_eq!(e.code, ErrorCode::Invalid, "{bad}: {e}");
    }
    // Not through a link that leaves `frontend/`.
    let outside = data.join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    std::os::unix::fs::symlink(&outside, fe.join("out")).unwrap();
    assert_eq!(add("out/x").await.unwrap_err().code, ErrorCode::PolicyDenied);
    assert!(std::fs::read_dir(&outside).unwrap().next().is_none());

    // The store learns where `frontend/` is from a read.
    let CommandResult::FrontendFile { path, .. } = h.execute(Command::FrontendRead { session_id: sid.clone(), path: "canvas.json".into() }).await.unwrap()
    else {
        panic!()
    };
    assert_eq!(std::path::Path::new(&path), fe.join("canvas.json"));

    // Only added files open (the success path runs `open`: not tested here): never a top-level
    // document, a folder, a missing file, a link, or what the core wrote.
    std::fs::write(fe.join("canvas.json"), "{}").unwrap();
    std::fs::create_dir_all(fe.join("tools/render_ui")).unwrap();
    std::fs::write(fe.join("tools/render_ui/a.json"), "{}").unwrap();
    std::os::unix::fs::symlink(fe.join("canvas.json"), fe.join("canvas/files/doc.json")).unwrap();
    for bad in ["canvas.json", "canvas/files", "canvas/files/missing.png", "canvas/files/doc.json", "tools/render_ui/a.json"] {
        let e = h.execute(Command::FrontendOpenFile { session_id: sid.clone(), path: bad.into() }).await.unwrap_err();
        assert_eq!(e.code, ErrorCode::NotFound, "{bad}: {e}");
    }
    for bad in ["../session.json", "out/x"] {
        let e = h.execute(Command::FrontendOpenFile { session_id: sid.clone(), path: bad.into() }).await.unwrap_err();
        assert_eq!(e.code, ErrorCode::PolicyDenied, "{bad}: {e}");
    }
}

#[tokio::test]
async fn frontend_file_change_is_reported() {
    use harness_core::api::AppEvent;
    use std::sync::Mutex;
    let (_dir, repo, data) = repo();
    let h = harness(&data);
    let sid = create(&h, &repo, None, false).await.unwrap();
    let fe = data.join("sessions").join(&sid).join("frontend");
    let changed = Arc::new(Mutex::new(Vec::new()));
    let c = changed.clone();
    let s = sid.clone();
    h.subscribe_app(Box::new(move |e: &AppEvent| {
        if let AppEvent::FrontendFileChanged { session_id, path } = e
            && *session_id == s
        {
            c.lock().unwrap().push(path.clone());
        }
        true
    }));

    // No watch before a Frontend read a file.
    std::fs::write(fe.join("canvas.json"), "{}").unwrap();
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(changed.lock().unwrap().is_empty());

    h.execute(Command::FrontendRead { session_id: sid.clone(), path: "canvas.json".into() }).await.unwrap();
    std::thread::sleep(Duration::from_millis(150));
    std::fs::write(fe.join("canvas.json"), r#"{"version":1,"elements":[]}"#).unwrap();
    tokio::time::sleep(Duration::from_millis(900)).await;
    assert_eq!(*changed.lock().unwrap(), vec!["canvas.json".to_owned()]);

    // An app write is reported too (the client compares hashes); its temp file is not.
    changed.lock().unwrap().clear();
    h.execute(Command::FrontendWrite { session_id: sid.clone(), path: "canvas.json".into(), content: "{}".into(), base_hash: None }).await.unwrap();
    tokio::time::sleep(Duration::from_millis(900)).await;
    assert_eq!(*changed.lock().unwrap(), vec!["canvas.json".to_owned()]);
}

/// A board stays on screen while its Session is archived and unarchived: it read once, so the watch
/// that archive stopped must start again with the unarchive.
#[tokio::test(flavor = "multi_thread")]
async fn unarchive_restarts_the_frontend_watch() {
    use harness_core::api::AppEvent;
    use std::sync::Mutex;
    let (_dir, repo, data) = repo();
    let h = harness(&data);
    let sid = create(&h, &repo, None, true).await.unwrap();
    let fe = data.join("sessions").join(&sid).join("frontend");
    let changed = Arc::new(Mutex::new(Vec::new()));
    let c = changed.clone();
    let s = sid.clone();
    h.subscribe_app(Box::new(move |e: &AppEvent| {
        if let AppEvent::FrontendFileChanged { session_id, path } = e
            && *session_id == s
        {
            c.lock().unwrap().push(path.clone());
        }
        true
    }));
    let write = |text: &str| std::fs::write(fe.join("canvas.json"), text).unwrap();

    h.execute(Command::FrontendRead { session_id: sid.clone(), path: "canvas.json".into() }).await.unwrap();
    h.execute(Command::ArchiveSession { session_id: sid.clone() }).await.unwrap();
    write("{}");
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(changed.lock().unwrap().is_empty(), "archived: no watch");

    h.execute(Command::UnarchiveSession { session_id: sid.clone() }).await.unwrap();
    std::thread::sleep(Duration::from_millis(150));
    write(r#"{"version":1,"elements":[]}"#);
    tokio::time::sleep(Duration::from_millis(900)).await;
    assert_eq!(*changed.lock().unwrap(), vec!["canvas.json".to_owned()], "unarchived: watched again, without a new read");

    // Again: the watch that the unarchive started is stopped and started again too.
    h.execute(Command::ArchiveSession { session_id: sid.clone() }).await.unwrap();
    h.execute(Command::UnarchiveSession { session_id: sid.clone() }).await.unwrap();
    changed.lock().unwrap().clear();
    std::thread::sleep(Duration::from_millis(150));
    write("{}");
    tokio::time::sleep(Duration::from_millis(900)).await;
    assert_eq!(*changed.lock().unwrap(), vec!["canvas.json".to_owned()], "watched after a second unarchive");

    // Not watched at the archive (no read of `frontend/` in this run): not watched after it.
    let other = create(&h, &repo, None, true).await.unwrap();
    let other_fe = data.join("sessions").join(&other).join("frontend");
    h.execute(Command::ArchiveSession { session_id: other.clone() }).await.unwrap();
    h.execute(Command::UnarchiveSession { session_id: other.clone() }).await.unwrap();
    let seen = Arc::new(Mutex::new(false));
    let (s2, o) = (seen.clone(), other.clone());
    h.subscribe_app(Box::new(move |e: &AppEvent| {
        if matches!(e, AppEvent::FrontendFileChanged { session_id, .. } if *session_id == o) {
            *s2.lock().unwrap() = true;
        }
        true
    }));
    std::fs::create_dir_all(&other_fe).unwrap();
    std::fs::write(other_fe.join("canvas.json"), "{}").unwrap();
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(!*seen.lock().unwrap(), "no watch without a read");
}

/// An archive whose git step fails leaves a live Session: the watch it stopped first is back.
#[tokio::test(flavor = "multi_thread")]
async fn failed_archive_keeps_the_frontend_watch() {
    use harness_core::api::AppEvent;
    use std::sync::Mutex;
    let (_dir, repo, data) = repo();
    let h = harness(&data);
    let sid = create(&h, &repo, None, true).await.unwrap();
    let fe = data.join("sessions").join(&sid).join("frontend");
    let changed = Arc::new(Mutex::new(Vec::new()));
    let c = changed.clone();
    let s = sid.clone();
    h.subscribe_app(Box::new(move |e: &AppEvent| {
        if let AppEvent::FrontendFileChanged { session_id, path } = e
            && *session_id == s
        {
            c.lock().unwrap().push(path.clone());
        }
        true
    }));
    h.execute(Command::FrontendRead { session_id: sid.clone(), path: "canvas.json".into() }).await.unwrap();

    // A locked Worktree is not removed by `git worktree remove --force`.
    let wt = summary(&h, &sid).await.unwrap().folder;
    sh(&repo, &["worktree", "lock", &wt]);
    assert!(h.execute(Command::ArchiveSession { session_id: sid.clone() }).await.is_err());
    assert!(!summary(&h, &sid).await.unwrap().archived);

    std::thread::sleep(Duration::from_millis(150));
    std::fs::write(fe.join("canvas.json"), "{}").unwrap();
    tokio::time::sleep(Duration::from_millis(900)).await;
    assert_eq!(*changed.lock().unwrap(), vec!["canvas.json".to_owned()], "still watched without a new read");
}

#[tokio::test]
async fn frontend_copy_files_copies_added_files_from_another_session() {
    use harness_core::api::ErrorCode;
    let (dir, repo, data) = repo();
    let h = harness(&data);
    let a = create(&h, &repo, None, false).await.unwrap();
    let b = create(&h, &repo, None, false).await.unwrap();
    let fe = |sid: &str| data.join("sessions").join(sid).join("frontend");
    std::fs::create_dir_all(fe(&a).join("canvas/files")).unwrap();
    std::fs::write(fe(&a).join("canvas/files/map.txt"), "map").unwrap();
    std::fs::write(fe(&a).join("canvas.json"), "{}").unwrap();
    std::fs::create_dir_all(fe(&b).join("canvas/files")).unwrap();
    std::fs::write(fe(&b).join("canvas/files/map.txt"), "mine").unwrap();
    let outside = dir.path().join("secret.txt");
    std::fs::write(&outside, "no").unwrap();
    std::os::unix::fs::symlink(&outside, fe(&a).join("canvas/files/leak.txt")).unwrap();

    let copy = |paths: &[&str]| {
        h.execute(Command::FrontendCopyFiles {
            session_id: b.clone(),
            dir: "canvas/files".into(),
            from_session_id: a.clone(),
            paths: paths.iter().map(|p| (*p).into()).collect(),
        })
    };
    let CommandResult::AddedFiles { files } = copy(&["canvas/files/map.txt"]).await.unwrap() else { panic!() };
    // A clashing name gets a suffix: the target's own file stays.
    assert_eq!(files[0].path, "canvas/files/map-2.txt");
    assert_eq!(std::fs::read_to_string(fe(&b).join("canvas/files/map-2.txt")).unwrap(), "map");
    assert_eq!(std::fs::read_to_string(fe(&b).join("canvas/files/map.txt")).unwrap(), "mine");

    // Only files a Frontend added, inside the other Session's frontend/.
    for bad in ["canvas.json", "../session.json", "canvas/files/missing.txt", "canvas/files/leak.txt"] {
        assert!(copy(&[bad]).await.is_err(), "{bad}");
    }
    assert_eq!(copy(&["canvas/files/missing.txt"]).await.unwrap_err().code, ErrorCode::NotFound);
    let e = h
        .execute(Command::FrontendCopyFiles {
            session_id: b.clone(),
            dir: "canvas/files".into(),
            from_session_id: "gone".into(),
            paths: vec!["canvas/files/map.txt".into()],
        })
        .await
        .unwrap_err();
    assert_eq!(e.code, ErrorCode::NotFound);
}
