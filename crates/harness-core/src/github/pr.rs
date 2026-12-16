//! PR queries, the PR fragment, and the parsers from GraphQL nodes to `PullRequest` and `PrInfo`.

use std::path::Path;

use serde_json::{Value, json};

use super::client::{gh, graphql};
use crate::api::{PrChecks, PrFilter, PrInfo, PrMergeState, PrMergeable, PrState, PullRequest, RepoId};

/// The PR fields beyond the PR itself that `PrInfo` and `PrDetails` read: whether it merges, and the required checks of
/// its base branch (classic branch protection and rulesets). Every part of `baseRef` is nullable: a part the token may
/// not read comes back `null` with an error, and the rest of the data still counts (`graphql_data`).
macro_rules! merge_and_required {
    () => {
        "mergeable mergeStateStatus baseRef { branchProtectionRule { requiredStatusCheckContexts } rules(first: 25) { nodes { type \
         parameters { ... on RequiredStatusChecksParameters { requiredStatusChecks { context } } } } } }"
    };
}
pub(super) use merge_and_required;

/// The page size of `statusCheckRollup.contexts`. With a full page, some checks may not be listed: no check counts as
/// expected then (it may have reported on a later page).
pub(super) const CONTEXTS_PAGE: usize = 100;

/// The PR fields both `PullRequest` and `PrInfo` read.
pub(crate) const PR_FRAGMENT: &str = concat!(
    "fragment pr on PullRequest { number title url state isDraft isCrossRepository headRefName \
     baseRefName additions deletions changedFiles updatedAt author { login } ",
    merge_and_required!(),
    " commits(last: 1) { nodes { commit { statusCheckRollup { \
     contexts(first: 100) { nodes { ... on CheckRun { name status conclusion startedAt checkSuite { workflowRun { workflow { name } } } } \
     ... on StatusContext { context state createdAt } } } } } } } }"
);

/// `PR_FRAGMENT` without the check runs: GitHub's own summary state only. A list of 50 PRs with every check run
/// fails with a 502 on busy repositories (many checks per PR).
const PR_LIST_FRAGMENT: &str = "fragment pr on PullRequest { number title isDraft isCrossRepository headRefName baseRefName updatedAt \
author { login } commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } }";

/// `PR_FRAGMENT` with GitHub's summary check state, the check counts by state and the check names (no workflow, no
/// times) instead of the check runs: cheap for lists. The counts include runs a re-run replaced.
pub(crate) const PR_SUMMARY_FRAGMENT: &str = concat!(
    "fragment pr on PullRequest { number title url state isDraft isCrossRepository \
     headRefName baseRefName additions deletions changedFiles updatedAt author { login } ",
    merge_and_required!(),
    " commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 100) { checkRunCount statusContextCount \
     checkRunCountsByState { state count } statusContextCountsByState { state count } \
     nodes { ... on CheckRun { name } ... on StatusContext { context } } } } } } } }"
);

/// GitHub's summary check state, from `PR_LIST_FRAGMENT` or `PR_SUMMARY_FRAGMENT`.
fn summary(pr: &Value) -> Option<&str> {
    pr["commits"]["nodes"][0]["commit"]["statusCheckRollup"]["state"].as_str()
}

/// The check runs and statuses of a PR from `PR_FRAGMENT` (names only from `PR_SUMMARY_FRAGMENT`).
fn rollup(pr: &Value) -> &[Value] {
    pr["commits"]["nodes"][0]["commit"]["statusCheckRollup"]["contexts"]["nodes"].as_array().map_or(&[][..], Vec::as_slice)
}

/// The required check contexts of the PR's base branch (`merge_and_required!`): classic branch protection, then
/// rulesets, each once. Parts GitHub did not give (no access) are left out.
pub(super) fn required_contexts(pr: &Value) -> Vec<String> {
    let base = &pr["baseRef"];
    let list = |v: &Value| v.as_array().map_or(&[][..], Vec::as_slice).to_vec();
    let classic = list(&base["branchProtectionRule"]["requiredStatusCheckContexts"]);
    let rules = list(&base["rules"]["nodes"])
        .into_iter()
        .filter(|r| r["type"] == "REQUIRED_STATUS_CHECKS")
        .flat_map(|r| list(&r["parameters"]["requiredStatusChecks"]))
        .map(|c| c["context"].clone());
    let mut out: Vec<String> = vec![];
    for c in classic.into_iter().chain(rules) {
        if let Some(c) = c.as_str().filter(|c| !c.is_empty())
            && !out.iter().any(|o| o == c)
        {
            out.push(c.to_owned());
        }
    }
    out
}

/// The name of a check run (`name`) or a commit status (`context`).
pub(super) fn check_name(c: &Value) -> Option<&str> {
    c["name"].as_str().filter(|s| !s.is_empty()).or_else(|| c["context"].as_str().filter(|s| !s.is_empty()))
}

/// The required contexts no check of `rollup` reported, in order. None when `rollup` may be cut off (a full page).
pub(super) fn expected<'a>(required: &'a [String], rollup: &[Value]) -> Vec<&'a str> {
    if rollup.len() >= CONTEXTS_PAGE {
        return vec![];
    }
    required.iter().map(String::as_str).filter(|r| !rollup.iter().any(|c| check_name(c) == Some(r))).collect()
}

/// A check run that was skipped: it neither passed nor failed, and does not count.
pub(super) fn skipped(c: &Value) -> bool {
    c["conclusion"].as_str().is_some_and(|s| s.eq_ignore_ascii_case("SKIPPED"))
}

/// Whether the PR merges, and GitHub's merge state. `UNKNOWN` (GitHub still computes it) is `None`.
fn merge(pr: &Value) -> (Option<PrMergeable>, Option<PrMergeState>) {
    let mergeable = match pr["mergeable"].as_str() {
        Some("MERGEABLE") => Some(PrMergeable::Mergeable),
        Some("CONFLICTING") => Some(PrMergeable::Conflicting),
        _ => None,
    };
    let state = match pr["mergeStateStatus"].as_str() {
        Some("CLEAN") => Some(PrMergeState::Clean),
        Some("DIRTY") => Some(PrMergeState::Dirty),
        Some("BEHIND") => Some(PrMergeState::Behind),
        Some("BLOCKED") => Some(PrMergeState::Blocked),
        Some("UNSTABLE") => Some(PrMergeState::Unstable),
        Some("HAS_HOOKS") => Some(PrMergeState::HasHooks),
        Some("DRAFT") => Some(PrMergeState::Draft),
        _ => None,
    };
    (mergeable, state)
}

/// A deleted account shows as null.
pub(crate) fn author(pr: &Value) -> String {
    pr["author"]["login"].as_str().unwrap_or("ghost").to_owned()
}

async fn folder_repo(folder: &Path) -> anyhow::Result<RepoId> {
    super::repos::origin_repo(folder).await.ok_or_else(|| crate::error::invalid(format!("{} has no GitHub remote", folder.display())))
}

pub async fn list_prs(folder: &Path, filter: PrFilter) -> anyhow::Result<Vec<PullRequest>> {
    let repo = folder_repo(folder).await?;
    let search = |who: &str| format!("repo:{}/{} is:pr is:open {who} sort:created-desc", repo.owner, repo.name);
    let nodes = match filter {
        PrFilter::Open => {
            let q = format!(
                "query($owner: String!, $name: String!) {{ repository(owner: $owner, name: $name) {{ pullRequests(first: 50, \
                 states: OPEN, orderBy: {{field: CREATED_AT, direction: DESC}}) {{ nodes {{ ...pr }} }} }} }} {PR_LIST_FRAGMENT}"
            );
            graphql(&q, json!({ "owner": repo.owner, "name": repo.name })).await?["repository"]["pullRequests"]["nodes"].take()
        }
        PrFilter::Mine => search_prs(&search("author:@me"), 50, PR_LIST_FRAGMENT).await?,
        PrFilter::ReviewRequested => search_prs(&search("review-requested:@me"), 50, PR_LIST_FRAGMENT).await?,
    };
    Ok(nodes.as_array().map_or(&[][..], Vec::as_slice).iter().filter_map(pull_request).collect())
}

/// PR nodes of an issue search (`query` is GitHub search syntax), with the fields of `fragment` (a `fragment pr on PullRequest`).
pub(crate) async fn search_prs(query: &str, first: u32, fragment: &str) -> anyhow::Result<Value> {
    let q = format!("query($q: String!, $first: Int!) {{ search(query: $q, type: ISSUE, first: $first) {{ nodes {{ ...pr }} }} }} {fragment}");
    Ok(graphql(&q, json!({ "q": query, "first": first })).await?["search"]["nodes"].take())
}

fn pull_request(v: &Value) -> Option<PullRequest> {
    let text = |k: &str| v[k].as_str().unwrap_or_default().to_owned();
    Some(PullRequest {
        checks: summary(v).map_or_else(|| checks(rollup(v), expected(&required_contexts(v), rollup(v)).len()), summary_checks),
        number: v["number"].as_u64()? as u32,
        title: text("title"),
        author: author(v),
        head: text("headRefName"),
        base: text("baseRefName"),
        draft: v["isDraft"].as_bool().unwrap_or(false),
        fork: v["isCrossRepository"].as_bool().unwrap_or(false),
        updated_at: text("updatedAt"),
    })
}

/// GitHub's rollup state (`PR_LIST_FRAGMENT`) as `PrChecks`.
fn summary_checks(state: &str) -> PrChecks {
    match state {
        "SUCCESS" => PrChecks::Passing,
        "FAILURE" | "ERROR" => PrChecks::Failing,
        _ => PrChecks::Pending,
    }
}

/// Rolls check runs (`conclusion`/`status`) and commit statuses (`state`) up into one state. `expected`: required
/// checks that have not reported yet; they are pending.
pub(crate) fn checks(rollup: &[serde_json::Value], expected: usize) -> PrChecks {
    let rollup = latest_runs(rollup);
    if rollup.is_empty() && expected == 0 {
        return PrChecks::None;
    }
    let mut pending = expected > 0;
    for c in rollup {
        match check_passed(c) {
            Some(false) => return PrChecks::Failing,
            Some(true) => {}
            None => pending = true,
        }
    }
    if pending { PrChecks::Pending } else { PrChecks::Passing }
}

/// Checks that passed, and all checks: skipped checks do not count, `expected` ones (not reported yet) do.
fn check_counts(rollup: &[serde_json::Value], expected: usize) -> (u32, u32) {
    let rollup: Vec<_> = latest_runs(rollup).into_iter().filter(|c| !skipped(c)).collect();
    (rollup.iter().filter(|c| check_passed(c) == Some(true)).count() as u32, (rollup.len() + expected) as u32)
}

/// `PR_SUMMARY_FRAGMENT`'s checks: GitHub's state (`state`) and the counts by state of `rollup` (the
/// `statusCheckRollup`), plus `expected` required checks as pending. The counts include runs a re-run replaced: while
/// GitHub's state has no failure, the failed ones are such runs and do not count.
fn summary_counts(rollup: &Value, state: &str, expected: usize) -> (PrChecks, u32, u32) {
    let mut checks = summary_checks(state);
    if expected > 0 && checks == PrChecks::Passing {
        checks = PrChecks::Pending;
    }
    let (mut passed, mut failed, mut pending) = (0, 0, expected as u64);
    let c = &rollup["contexts"];
    for by in [&c["checkRunCountsByState"], &c["statusContextCountsByState"]] {
        for s in by.as_array().map_or(&[][..], Vec::as_slice) {
            let (state, n) = (s["state"].as_str().unwrap_or(""), s["count"].as_u64().unwrap_or(0));
            match state_passed(state) {
                _ if state.eq_ignore_ascii_case("SKIPPED") => {}
                Some(true) => passed += n,
                Some(false) => failed += n,
                None => pending += n,
            }
        }
    }
    if checks != PrChecks::Failing {
        failed = 0;
    }
    (checks, passed as u32, (passed + failed + pending) as u32)
}

/// The newest run of each check, as GitHub shows them. A commit keeps the runs a re-run or a newer
/// push replaced (often `CANCELLED`); they must not count. Key: workflow + check name (`context` for
/// a commit status). Newest: latest `startedAt`/`createdAt`; no time yet (queued) is newest. Entries
/// without a name stay.
pub(super) fn latest_runs(rollup: &[serde_json::Value]) -> Vec<&serde_json::Value> {
    let text = |c: &serde_json::Value, k: &str| c[k].as_str().filter(|s| !s.is_empty()).map(str::to_owned);
    let key = |c: &serde_json::Value| {
        let name = text(c, "name").or_else(|| text(c, "context"))?;
        let workflow = text(c, "workflowName").or_else(|| text(&c["checkSuite"]["workflowRun"]["workflow"], "name"));
        Some((workflow.unwrap_or_default(), name))
    };
    let time = |c: &serde_json::Value| text(c, "startedAt").or_else(|| text(c, "createdAt"));
    let newer = |a: &serde_json::Value, b: &serde_json::Value| match (time(a), time(b)) {
        (None, _) => true,
        (Some(_), None) => false,
        (Some(a), Some(b)) => a >= b,
    };
    let mut out: Vec<&serde_json::Value> = vec![];
    let mut keys: Vec<Option<(String, String)>> = vec![];
    for c in rollup {
        let k = key(c);
        match k.as_ref().and_then(|k| keys.iter().position(|o| o.as_ref() == Some(k))) {
            Some(i) if newer(c, out[i]) => out[i] = c,
            Some(_) => {}
            None => {
                out.push(c);
                keys.push(k);
            }
        }
    }
    out
}

/// One check: passed, failed, or `None` while it runs.
pub(super) fn check_passed(c: &serde_json::Value) -> Option<bool> {
    state_passed(c["conclusion"].as_str().filter(|s| !s.is_empty()).or(c["state"].as_str()).unwrap_or(""))
}

/// A check run conclusion or status, or a commit status state: passed, failed, or `None` while it runs.
fn state_passed(s: &str) -> Option<bool> {
    match s.to_ascii_uppercase().as_str() {
        "FAILURE" | "ERROR" | "TIMED_OUT" | "CANCELLED" | "ACTION_REQUIRED" | "STARTUP_FAILURE" => Some(false),
        "SUCCESS" | "NEUTRAL" | "SKIPPED" => Some(true),
        _ => None,
    }
}

pub async fn view_pr(folder: &Path, number: u32) -> anyhow::Result<PullRequest> {
    let repo = folder_repo(folder).await?;
    let q = format!(
        "query($owner: String!, $name: String!, $number: Int!) {{ repository(owner: $owner, name: $name) {{ \
         pullRequest(number: $number) {{ ...pr }} }} }} {PR_FRAGMENT}"
    );
    let data = graphql(&q, json!({ "owner": repo.owner, "name": repo.name, "number": number })).await?;
    pull_request(&data["repository"]["pullRequest"]).ok_or_else(|| crate::error::not_found(format!("PR #{number} not found in {}/{}", repo.owner, repo.name)))
}

/// Checks the PR out in `dir` (a fresh detached Worktree, or a clean folder): on its head branch
/// name when that is free, else on `fallback`. Returns the branch.
pub async fn checkout_pr(dir: &Path, number: u32, fallback: &str) -> anyhow::Result<String> {
    let n = number.to_string();
    if gh(dir, &["pr", "checkout", &n]).await.is_err() {
        gh(dir, &["pr", "checkout", &n, "--branch", fallback]).await?;
    }
    crate::git::current_branch(dir).await?.ok_or_else(|| anyhow::anyhow!("PR #{number} checkout left HEAD detached"))
}

/// A PR just opened.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CreatedPr {
    pub number: u32,
    pub url: String,
}

/// Opens a PR in `repo` from the branch checked out in `folder`. `head` is `branch`, or `owner:branch` when the branch
/// was pushed to a fork.
pub async fn create_pr(folder: &Path, repo: &RepoId, head: &str, base: &str, title: &str, body: &str, draft: bool) -> anyhow::Result<CreatedPr> {
    let slug = format!("{}/{}", repo.owner, repo.name);
    let mut args = vec!["pr", "create", "--repo", &slug, "--head", head, "--base", base, "--title", title, "--body", body];
    if draft {
        args.push("--draft");
    }
    let out = gh(folder, &args).await?;
    parse_created(&out).ok_or_else(|| anyhow::anyhow!("gh pr create: no PR URL in its output: {}", out.trim()))
}

/// The PR URL `gh pr create` prints (its last line, `.../pull/<n>`).
fn parse_created(out: &str) -> Option<CreatedPr> {
    let url = out.lines().rev().map(str::trim).find(|l| l.starts_with("http") && l.contains("/pull/"))?;
    let number = url.rsplit('/').next()?.parse().ok()?;
    Some(CreatedPr { number, url: url.to_owned() })
}

/// PRs of a `headRefName` result, minus fork PRs: `headRefName` matches the branch name in any fork (a fork's `main` too).
pub(super) fn branch_prs(repo: &RepoId, list: &[Value]) -> Vec<PrInfo> {
    list.iter().filter(|v| v["isCrossRepository"] != true).filter_map(|v| pr_info(repo, v)).collect()
}

/// A PR from `PR_FRAGMENT`, or `PR_SUMMARY_FRAGMENT` (check counts from GitHub's counts by state).
pub(super) fn pr_info(repo: &RepoId, v: &Value) -> Option<PrInfo> {
    let rollup = rollup(v);
    let expected = expected(&required_contexts(v), rollup).len();
    let (checks, checks_passed, checks_total) = match summary(v) {
        Some(s) => summary_counts(&v["commits"]["nodes"][0]["commit"]["statusCheckRollup"], s, expected),
        None => {
            let (passed, total) = check_counts(rollup, expected);
            (checks(rollup, expected), passed, total)
        }
    };
    let (mergeable, merge_state) = merge(v);
    let num = |k: &str| v[k].as_u64().unwrap_or(0) as u32;
    let text = |k: &str| v[k].as_str().unwrap_or_default().to_owned();
    let state = match (v["state"].as_str()?, v["isDraft"].as_bool().unwrap_or(false)) {
        ("MERGED", _) => PrState::Merged,
        ("CLOSED", _) => PrState::Closed,
        (_, true) => PrState::Draft,
        _ => PrState::Open,
    };
    Some(PrInfo {
        repo: repo.clone(),
        number: v["number"].as_u64()? as u32,
        title: text("title"),
        author: author(v),
        state,
        checks,
        checks_passed,
        checks_total,
        mergeable,
        merge_state,
        additions: num("additions"),
        deletions: num("deletions"),
        changed_files: num("changedFiles"),
        updated_at: text("updatedAt"),
        url: text("url"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn repo(o: &str, n: &str) -> RepoId {
        RepoId { owner: o.into(), name: n.into() }
    }

    #[test]
    fn reads_summary_state() {
        let pr = |state: Value| json!({"number": 1, "commits": {"nodes": [{"commit": {"statusCheckRollup": state}}]}});
        let c = |v: Value| pull_request(&v).unwrap().checks;
        assert_eq!(c(pr(json!({"state": "SUCCESS"}))), PrChecks::Passing);
        assert_eq!(c(pr(json!({"state": "ERROR"}))), PrChecks::Failing);
        assert_eq!(c(pr(json!({"state": "EXPECTED"}))), PrChecks::Pending);
        assert_eq!(c(pr(Value::Null)), PrChecks::None);
    }

    #[test]
    fn rolls_up_checks() {
        assert_eq!(checks(&[], 0), PrChecks::None);
        assert_eq!(checks(&[], 2), PrChecks::Pending);
        assert_eq!(checks(&[json!({"conclusion": "SUCCESS"}), json!({"state": "SUCCESS"})], 0), PrChecks::Passing);
        assert_eq!(checks(&[json!({"conclusion": "SUCCESS"}), json!({"state": "SUCCESS"})], 1), PrChecks::Pending);
        assert_eq!(checks(&[json!({"conclusion": "SUCCESS"}), json!({"status": "IN_PROGRESS", "conclusion": ""})], 0), PrChecks::Pending);
        assert_eq!(checks(&[json!({"status": "IN_PROGRESS"}), json!({"conclusion": "FAILURE"})], 1), PrChecks::Failing);
        assert_eq!(checks(&[json!({"state": "PENDING"})], 0), PrChecks::Pending);
    }

    #[test]
    fn counts_checks() {
        assert_eq!(check_counts(&[], 0), (0, 0));
        assert_eq!(check_counts(&[json!({"conclusion": "SKIPPED"})], 3), (0, 3));
        let rollup = [
            json!({"conclusion": "SUCCESS"}),
            json!({"conclusion": "SKIPPED"}),
            json!({"state": "SUCCESS"}),
            json!({"status": "IN_PROGRESS", "conclusion": null}),
            json!({"conclusion": "FAILURE"}),
        ];
        assert_eq!(check_counts(&rollup, 0), (2, 4));
    }

    #[test]
    fn ignores_replaced_runs() {
        // Flat shape (`workflowName`): a cancelled first run, then the re-run of the same check.
        let rollup = [
            json!({"name": "test", "workflowName": "CI", "conclusion": "CANCELLED", "startedAt": "2026-11-13T08:50:15Z"}),
            json!({"name": "lint", "workflowName": "CI", "conclusion": "CANCELLED", "startedAt": "2026-11-13T08:50:15Z"}),
            json!({"name": "test", "workflowName": "CI", "conclusion": "SUCCESS", "startedAt": "2026-11-13T08:50:22Z"}),
            json!({"name": "lint", "workflowName": "CI", "status": "QUEUED", "conclusion": ""}),
            json!({"name": "test", "workflowName": "Other", "conclusion": "SUCCESS", "startedAt": "2026-11-13T08:40:00Z"}),
        ];
        assert_eq!(checks(&rollup, 0), PrChecks::Pending);
        assert_eq!(check_counts(&rollup, 0), (2, 3));
        // GraphQL shape: the workflow name sits under checkSuite. Order does not matter.
        let wf = json!({"workflowRun": {"workflow": {"name": "CI"}}});
        let rollup = [
            json!({"name": "test", "checkSuite": wf, "conclusion": "SUCCESS", "startedAt": "2026-11-13T08:50:22Z"}),
            json!({"name": "test", "checkSuite": wf, "conclusion": "CANCELLED", "startedAt": "2026-11-13T08:50:15Z"}),
            json!({"context": "ci/x", "state": "FAILURE", "createdAt": "2026-11-13T08:00:00Z"}),
            json!({"context": "ci/x", "state": "SUCCESS", "createdAt": "2026-11-13T09:00:00Z"}),
        ];
        assert_eq!(checks(&rollup, 0), PrChecks::Passing);
        assert_eq!(check_counts(&rollup, 0), (2, 2));
    }

    #[test]
    fn reads_states_and_checks() {
        let r = repo("supabase", "spark");
        let state = |s: &str, draft: bool| pr_info(&r, &json!({"number": 1, "state": s, "isDraft": draft})).unwrap().state;
        assert_eq!(state("OPEN", false), PrState::Open);
        assert_eq!(state("OPEN", true), PrState::Draft);
        assert_eq!(state("MERGED", false), PrState::Merged);
        assert_eq!(state("CLOSED", true), PrState::Closed);
        let p = pr_info(
            &r,
            &json!({"number": 4, "state": "OPEN", "isDraft": false, "author": null, "commits": {"nodes": [{"commit": {"statusCheckRollup":
            {"contexts": {"nodes": [{"conclusion": "SUCCESS"}, {"status": "IN_PROGRESS", "conclusion": null}]}}}}]}}),
        )
        .unwrap();
        assert_eq!((p.author.as_str(), p.checks, p.checks_passed, p.checks_total), ("ghost", PrChecks::Pending, 1, 2));
        assert_eq!(pr_info(&r, &Value::Null), None);
    }

    /// Base branch rules as `merge_and_required!` reads them: a classic rule and a ruleset that both name `test`.
    fn base_ref(classic: &[&str], ruleset: &[&str]) -> Value {
        let checks: Vec<Value> = ruleset.iter().map(|c| json!({"context": c})).collect();
        json!({
            "branchProtectionRule": {"requiredStatusCheckContexts": classic},
            "rules": {"nodes": [
                {"type": "PULL_REQUEST", "parameters": {}},
                {"type": "REQUIRED_STATUS_CHECKS", "parameters": {"requiredStatusChecks": checks}}
            ]}
        })
    }

    #[test]
    fn reads_required_contexts() {
        let pr = json!({"baseRef": base_ref(&["test", "lint"], &["test", "build"])});
        assert_eq!(required_contexts(&pr), ["test", "lint", "build"]);
        // No access to the classic rule (null, with an error) and no rules: what is left.
        let pr = json!({"baseRef": {"branchProtectionRule": null, "rules": {"nodes": [{"type": "REQUIRED_STATUS_CHECKS",
            "parameters": {"requiredStatusChecks": [{"context": "build"}]}}]}}});
        assert_eq!(required_contexts(&pr), ["build"]);
        assert!(required_contexts(&json!({"baseRef": null})).is_empty());
        let required = ["test".to_owned(), "build".to_owned()];
        assert_eq!(expected(&required, &[json!({"name": "test"}), json!({"context": "deploy"})]), ["build"]);
        let full = vec![json!({"name": "other"}); CONTEXTS_PAGE];
        assert!(expected(&required, &full).is_empty(), "a full page may hide the required checks");
    }

    #[test]
    fn counts_expected_required_checks() {
        let r = repo("acme", "soup");
        // Summary (the card): one skipped check reported, three required checks waiting. GitHub still says SUCCESS.
        let pr = json!({"number": 5, "state": "OPEN", "baseRef": base_ref(&["test"], &["lint", "build", "docs"]),
        "commits": {"nodes": [{"commit": {"statusCheckRollup": {"state": "SUCCESS", "contexts": {
            "checkRunCount": 1, "statusContextCount": 0,
            "checkRunCountsByState": [{"state": "SKIPPED", "count": 1}, {"state": "SUCCESS", "count": 0}],
            "statusContextCountsByState": [],
            "nodes": [{"name": "docs"}]
        }}}}]}});
        let p = pr_info(&r, &pr).unwrap();
        assert_eq!((p.checks, p.checks_passed, p.checks_total), (PrChecks::Pending, 0, 3));
        // No check reported at all (no rollup): every required check waits.
        let pr =
            json!({"number": 6, "state": "OPEN", "baseRef": base_ref(&["test"], &["lint"]), "commits": {"nodes": [{"commit": {"statusCheckRollup": null}}]}});
        let p = pr_info(&r, &pr).unwrap();
        assert_eq!((p.checks, p.checks_passed, p.checks_total), (PrChecks::Pending, 0, 2));
        // Full (the header): `test` passed, `lint` waits.
        let pr = json!({"number": 7, "state": "OPEN", "baseRef": base_ref(&["test", "lint"], &[]),
        "commits": {"nodes": [{"commit": {"statusCheckRollup": {"contexts": {"nodes": [
            {"name": "test", "status": "COMPLETED", "conclusion": "SUCCESS"}
        ]}}}}]}});
        let p = pr_info(&r, &pr).unwrap();
        assert_eq!((p.checks, p.checks_passed, p.checks_total), (PrChecks::Pending, 1, 2));
    }

    #[test]
    fn summary_counts_drop_replaced_failures() {
        let rollup = |state: &str| {
            json!({"state": state, "contexts": {
                "checkRunCountsByState": [{"state": "SUCCESS", "count": 4}, {"state": "CANCELLED", "count": 1}, {"state": "IN_PROGRESS", "count": 1}],
                "statusContextCountsByState": [{"state": "SUCCESS", "count": 1}, {"state": "ERROR", "count": 0}]
            }})
        };
        // GitHub reports no failure: the cancelled run was replaced by a re-run.
        assert_eq!(summary_counts(&rollup("PENDING"), "PENDING", 0), (PrChecks::Pending, 5, 6));
        assert_eq!(summary_counts(&rollup("FAILURE"), "FAILURE", 2), (PrChecks::Failing, 5, 9));
    }

    #[test]
    fn reads_mergeable() {
        let r = repo("acme", "soup");
        let p = |m: Value, s: Value| {
            let p = pr_info(&r, &json!({"number": 1, "state": "OPEN", "mergeable": m, "mergeStateStatus": s})).unwrap();
            (p.mergeable, p.merge_state)
        };
        assert_eq!(p(json!("CONFLICTING"), json!("DIRTY")), (Some(PrMergeable::Conflicting), Some(PrMergeState::Dirty)));
        assert_eq!(p(json!("MERGEABLE"), json!("BEHIND")), (Some(PrMergeable::Mergeable), Some(PrMergeState::Behind)));
        assert_eq!(p(json!("UNKNOWN"), json!("UNKNOWN")), (None, None));
        assert_eq!(p(Value::Null, Value::Null), (None, None));
    }

    #[test]
    fn reads_pr_info_without_merge_fields() {
        // A `PrInfo` an older build sent or cached has no `mergeable`/`merge_state`.
        let old = json!({"repo": {"owner": "acme", "name": "soup"}, "number": 3, "title": "Lids", "author": "ada", "state": "open",
            "checks": "passing", "checks_passed": 2, "checks_total": 2, "additions": 1, "deletions": 0, "changed_files": 1,
            "updated_at": "2026-11-01T10:00:00Z", "url": "https://github.com/acme/soup/pull/3"});
        let p: PrInfo = serde_json::from_value(old).unwrap();
        assert_eq!((p.mergeable, p.merge_state), (None, None));
        let old = json!({"name": "test", "state": "passed", "url": null});
        assert!(!serde_json::from_value::<crate::api::PrCheck>(old).unwrap().required);
    }

    #[test]
    fn reads_the_created_pr() {
        let got = parse_created("Warning: 1 uncommitted change\n\nhttps://github.com/o/r/pull/176\n").unwrap();
        assert_eq!((got.number, got.url.as_str()), (176, "https://github.com/o/r/pull/176"));
        assert_eq!(parse_created("nothing"), None);
    }

    #[test]
    fn branch_prs_skip_forks() {
        let r = repo("tursodatabase", "turso");
        let list = [json!({"number": 11497, "state": "CLOSED", "isCrossRepository": true}), json!({"number": 12, "state": "OPEN", "isCrossRepository": false})];
        assert_eq!(branch_prs(&r, &list).iter().map(|p| p.number).collect::<Vec<_>>(), [12]);
    }
}
