//! PR details for a PR preview (one GraphQL query): description, branches, reviews, every check (required checks
//! that have not reported yet too), labels and linked issues.

use serde_json::{Value, json};

use super::client::{graphql_data, graphql_raw};
use super::pr::{check_name, check_passed, expected, latest_runs, merge_and_required, required_contexts, skipped};
use crate::api::{PrCheck, PrCheckState, PrDetails, PrLinkedIssue, PrRefKey, PrReview, PrReviewDecision, PrReviewState, RepoId};

/// `isRequired` marks the checks the base branch requires, also ones `required_contexts` cannot see (classic branch
/// protection is hidden from users who do not administer the repo).
const QUERY: &str = concat!(
    "query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { \
     pullRequest(number: $number) { body baseRefName headRefName reviewDecision ",
    merge_and_required!(),
    " latestReviews(first: 50) { nodes { author { login } state } } labels(first: 50) { nodes { name } } \
     closingIssuesReferences(first: 50) { nodes { number title url repository { name owner { login } } } } \
     commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes { \
     ... on CheckRun { name status conclusion detailsUrl startedAt isRequired(pullRequestNumber: $number) \
     checkSuite { workflowRun { workflow { name } } } } \
     ... on StatusContext { context state targetUrl createdAt isRequired(pullRequestNumber: $number) } } } } } } } } } }"
);

/// The details of one PR; `None` when the repo or PR does not exist (or the user may not see it).
pub(super) async fn fetch_details(key: &PrRefKey) -> anyhow::Result<Option<PrDetails>> {
    let vars = json!({ "owner": key.repo.owner, "name": key.repo.name, "number": key.number });
    let body = graphql_raw(QUERY, vars).await?;
    parse_response(&body)
}

/// A missing repo or PR comes back as `null` (with a NOT_FOUND error): `None`. Fails only without `data`.
fn parse_response(body: &str) -> anyhow::Result<Option<PrDetails>> {
    let data = graphql_data(serde_json::from_str(body)?)?;
    let pr = &data["repository"]["pullRequest"];
    Ok(pr.is_object().then(|| parse_details(pr)))
}

fn text(v: &Value, k: &str) -> Option<String> {
    v[k].as_str().filter(|s| !s.is_empty()).map(str::to_owned)
}

/// The `nodes` of a GraphQL connection.
fn nodes(v: &Value) -> &[Value] {
    v["nodes"].as_array().map(Vec::as_slice).unwrap_or_default()
}

pub(super) fn parse_details(v: &Value) -> PrDetails {
    let review_decision = match v["reviewDecision"].as_str().unwrap_or("") {
        "APPROVED" => Some(PrReviewDecision::Approved),
        "CHANGES_REQUESTED" => Some(PrReviewDecision::ChangesRequested),
        "REVIEW_REQUIRED" => Some(PrReviewDecision::ReviewRequired),
        _ => None,
    };
    let reviews = nodes(&v["latestReviews"])
        .iter()
        .filter_map(|r| {
            let state = match r["state"].as_str()? {
                "APPROVED" => PrReviewState::Approved,
                "CHANGES_REQUESTED" => PrReviewState::ChangesRequested,
                "COMMENTED" => PrReviewState::Commented,
                "DISMISSED" => PrReviewState::Dismissed,
                "PENDING" => PrReviewState::Pending,
                _ => return None,
            };
            Some(PrReview { author: text(&r["author"], "login")?, state })
        })
        .collect();
    let rollup = nodes(&v["commits"]["nodes"][0]["commit"]["statusCheckRollup"]["contexts"]);
    let required = required_contexts(v);
    let mut checks: Vec<PrCheck> = latest_runs(rollup).into_iter().filter_map(|c| check(c, &required)).collect();
    checks.extend(expected(&required, rollup).into_iter().map(|name| PrCheck {
        name: name.to_owned(),
        state: PrCheckState::Expected,
        url: None,
        required: true,
    }));
    let labels = nodes(&v["labels"]).iter().filter_map(|l| text(l, "name")).collect();
    let linked_issues = nodes(&v["closingIssuesReferences"])
        .iter()
        .filter_map(|i| {
            let repo = &i["repository"];
            let repo = match (text(&repo["owner"], "login"), text(repo, "name")) {
                (Some(owner), Some(name)) => Some(RepoId { owner, name }),
                _ => None,
            };
            Some(PrLinkedIssue { number: u32::try_from(i["number"].as_u64()?).ok()?, title: text(i, "title").unwrap_or_default(), url: text(i, "url")?, repo })
        })
        .collect();
    PrDetails {
        body: v["body"].as_str().unwrap_or("").trim().to_owned(),
        base_ref: text(v, "baseRefName").unwrap_or_default(),
        head_ref: text(v, "headRefName").unwrap_or_default(),
        review_decision,
        reviews,
        checks,
        labels,
        linked_issues,
    }
}

/// A check run (`name`, `status`, `conclusion`, `detailsUrl`) or a commit status (`context`, `state`, `targetUrl`).
/// Required: GitHub says so (`isRequired`), or its name is one of `required`.
fn check(c: &Value, required: &[String]) -> Option<PrCheck> {
    let name = check_name(c)?.to_owned();
    let state = match check_passed(c) {
        _ if skipped(c) => PrCheckState::Skipped,
        Some(true) => PrCheckState::Passed,
        Some(false) => PrCheckState::Failed,
        None => PrCheckState::Pending,
    };
    let required = c["isRequired"] == true || required.contains(&name);
    Some(PrCheck { url: text(c, "detailsUrl").or_else(|| text(c, "targetUrl")), name, state, required })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn response(pr: Value) -> String {
        json!({"data": {"repository": {"pullRequest": pr}}}).to_string()
    }

    #[test]
    fn reads_the_graphql_pr() {
        let wf = json!({"workflowRun": {"workflow": {"name": "CI"}}});
        let pr = json!({
            "body": "Adds the soup timer.\n",
            "baseRefName": "main",
            "headRefName": "feat/soup-timer",
            "reviewDecision": "CHANGES_REQUESTED",
            "latestReviews": {"nodes": [
                {"author": {"login": "ada"}, "state": "APPROVED"},
                {"author": {"login": "bob"}, "state": "CHANGES_REQUESTED"},
                {"author": {"login": "cy"}, "state": "SOMETHING_NEW"},
                {"author": null, "state": "APPROVED"}
            ]},
            "labels": {"nodes": [{"name": "kitchen"}, {"name": "timer"}]},
            "closingIssuesReferences": {"nodes": [
                {"number": 12, "title": "Soup boils over", "url": "https://github.com/acme/soup/issues/12", "repository": {"name": "soup", "owner": {"login": "acme"}}},
                {"number": 7, "title": "Pans need lids", "url": "https://github.com/acme/pans/issues/7", "repository": {"name": "pans", "owner": {"login": "acme"}}}
            ]},
            "commits": {"nodes": [{"commit": {"statusCheckRollup": {"contexts": {"nodes": [
                {"name": "test", "checkSuite": wf, "status": "COMPLETED", "conclusion": "FAILURE", "detailsUrl": "https://example.test/run/1", "startedAt": "2026-11-13T08:50:22Z"},
                {"name": "test", "checkSuite": wf, "status": "COMPLETED", "conclusion": "CANCELLED", "detailsUrl": "https://example.test/run/0", "startedAt": "2026-11-13T08:40:00Z"},
                {"name": "lint", "checkSuite": wf, "status": "IN_PROGRESS", "conclusion": null, "detailsUrl": null, "startedAt": null},
                {"name": "docs", "checkSuite": wf, "status": "COMPLETED", "conclusion": "SKIPPED", "startedAt": "2026-11-13T08:50:00Z"},
                {"context": "deploy/preview", "state": "SUCCESS", "targetUrl": "https://example.test/deploy", "createdAt": "2026-11-13T08:51:00Z"}
            ]}}}}]}
        });
        let d = parse_response(&response(pr)).unwrap().unwrap();
        assert_eq!(d.body, "Adds the soup timer.");
        assert_eq!((d.base_ref.as_str(), d.head_ref.as_str()), ("main", "feat/soup-timer"));
        assert_eq!(d.review_decision, Some(PrReviewDecision::ChangesRequested));
        assert_eq!(
            d.reviews,
            vec![PrReview { author: "ada".into(), state: PrReviewState::Approved }, PrReview { author: "bob".into(), state: PrReviewState::ChangesRequested }]
        );
        assert_eq!(
            d.checks,
            vec![
                PrCheck { name: "test".into(), state: PrCheckState::Failed, url: Some("https://example.test/run/1".into()), required: false },
                PrCheck { name: "lint".into(), state: PrCheckState::Pending, url: None, required: false },
                PrCheck { name: "docs".into(), state: PrCheckState::Skipped, url: None, required: false },
                PrCheck { name: "deploy/preview".into(), state: PrCheckState::Passed, url: Some("https://example.test/deploy".into()), required: false },
            ]
        );
        assert_eq!(d.labels, vec!["kitchen", "timer"]);
        assert_eq!(
            d.linked_issues,
            vec![
                PrLinkedIssue {
                    number: 12,
                    title: "Soup boils over".into(),
                    url: "https://github.com/acme/soup/issues/12".into(),
                    repo: Some(RepoId { owner: "acme".into(), name: "soup".into() })
                },
                PrLinkedIssue {
                    number: 7,
                    title: "Pans need lids".into(),
                    url: "https://github.com/acme/pans/issues/7".into(),
                    repo: Some(RepoId { owner: "acme".into(), name: "pans".into() })
                },
            ]
        );
    }

    #[test]
    fn reads_an_empty_pr() {
        let pr = json!({"body": "", "reviewDecision": null, "latestReviews": {"nodes": []}, "labels": {"nodes": []},
            "closingIssuesReferences": {"nodes": []}, "commits": {"nodes": [{"commit": {"statusCheckRollup": null}}]}});
        let d = parse_response(&response(pr)).unwrap().unwrap();
        assert_eq!(d.body, "");
        assert_eq!(d.review_decision, None);
        assert!(d.checks.is_empty() && d.reviews.is_empty() && d.labels.is_empty() && d.linked_issues.is_empty());
    }

    #[test]
    fn adds_required_checks_that_have_not_reported() {
        // GitHub lists only reported checks: `docs` was skipped, `test`, `lint` and `build` are required and waiting.
        let pr = json!({
            "body": "", "latestReviews": {"nodes": []}, "labels": {"nodes": []}, "closingIssuesReferences": {"nodes": []},
            "baseRef": {
                "branchProtectionRule": {"requiredStatusCheckContexts": ["test"]},
                "rules": {"nodes": [{"type": "REQUIRED_STATUS_CHECKS", "parameters": {"requiredStatusChecks": [
                    {"context": "lint"}, {"context": "build"}, {"context": "test"}
                ]}}]}
            },
            "commits": {"nodes": [{"commit": {"statusCheckRollup": {"contexts": {"nodes": [
                {"name": "docs", "status": "COMPLETED", "conclusion": "SKIPPED", "isRequired": false},
                {"name": "spell", "status": "COMPLETED", "conclusion": "SUCCESS", "isRequired": true}
            ]}}}}]}
        });
        let d = parse_response(&response(pr)).unwrap().unwrap();
        let expected = |name: &str| PrCheck { name: name.into(), state: PrCheckState::Expected, url: None, required: true };
        assert_eq!(
            d.checks,
            vec![
                PrCheck { name: "docs".into(), state: PrCheckState::Skipped, url: None, required: false },
                PrCheck { name: "spell".into(), state: PrCheckState::Passed, url: None, required: true },
                expected("test"),
                expected("lint"),
                expected("build"),
            ]
        );
    }

    #[test]
    fn uses_partial_data_when_a_part_fails() {
        // The token may not read the classic rule: GitHub nulls it, adds an error, and the rest still comes.
        let body = json!({
            "data": {"repository": {"pullRequest": {
                "body": "Lids.", "baseRefName": "main", "headRefName": "lids", "latestReviews": {"nodes": []}, "labels": {"nodes": []},
                "closingIssuesReferences": {"nodes": []},
                "baseRef": {"branchProtectionRule": null, "rules": {"nodes": [{"type": "REQUIRED_STATUS_CHECKS",
                    "parameters": {"requiredStatusChecks": [{"context": "test"}]}}]}},
                "commits": {"nodes": [{"commit": {"statusCheckRollup": null}}]}
            }}},
            "errors": [{"type": "FORBIDDEN", "path": ["repository", "pullRequest", "baseRef", "branchProtectionRule"],
                "message": "Resource not accessible by integration"}]
        });
        let d = parse_response(&body.to_string()).unwrap().unwrap();
        assert_eq!(d.body, "Lids.");
        assert_eq!(d.checks, vec![PrCheck { name: "test".into(), state: PrCheckState::Expected, url: None, required: true }]);
    }

    #[test]
    fn a_missing_repo_or_pr_is_none() {
        let pr = json!({"data": {"repository": {"pullRequest": null}},
            "errors": [{"type": "NOT_FOUND", "path": ["repository", "pullRequest"], "message": "Could not resolve to a PullRequest with the number of 9."}]});
        assert_eq!(parse_response(&pr.to_string()).unwrap(), None);
        let repo = json!({"data": {"repository": null},
            "errors": [{"type": "NOT_FOUND", "path": ["repository"], "message": "Could not resolve to a Repository with the name 'acme/gone'."}]});
        assert_eq!(parse_response(&repo.to_string()).unwrap(), None);
        let none = json!({"errors": [{"message": "Something went wrong"}]});
        assert!(parse_response(&none.to_string()).is_err());
    }
}
