//! PR details for a PR preview (`gh pr view --json`): description, branches, reviews, every check, labels and linked issues.

use serde_json::Value;

use super::client::gh_in;
use super::pr::{check_passed, latest_runs};
use crate::api::{PrCheck, PrCheckState, PrDetails, PrLinkedIssue, PrRefKey, PrReview, PrReviewDecision, PrReviewState, RepoId};

const FIELDS: &str = "body,baseRefName,headRefName,reviewDecision,latestReviews,statusCheckRollup,labels,closingIssuesReferences";

/// The details of one PR; `None` when it does not exist.
pub(super) async fn fetch_details(key: &PrRefKey) -> anyhow::Result<Option<PrDetails>> {
    let repo = format!("{}/{}", key.repo.owner, key.repo.name);
    let number = key.number.to_string();
    match gh_in(None, &["pr", "view", &number, "--repo", &repo, "--json", FIELDS]).await {
        Ok(out) => Ok(Some(parse_details(&serde_json::from_str(&out)?))),
        Err(e) if not_found(&e.to_string()) => Ok(None),
        Err(e) => Err(e),
    }
}

/// `gh pr view` of a PR (or repo) that does not exist, or one the user may not see.
fn not_found(message: &str) -> bool {
    message.contains("Could not resolve to a") || message.contains("no pull requests found")
}

fn text(v: &Value, k: &str) -> Option<String> {
    v[k].as_str().filter(|s| !s.is_empty()).map(str::to_owned)
}

fn list(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}

pub(super) fn parse_details(v: &Value) -> PrDetails {
    let review_decision = match v["reviewDecision"].as_str().unwrap_or("") {
        "APPROVED" => Some(PrReviewDecision::Approved),
        "CHANGES_REQUESTED" => Some(PrReviewDecision::ChangesRequested),
        "REVIEW_REQUIRED" => Some(PrReviewDecision::ReviewRequired),
        _ => None,
    };
    let reviews = list(&v["latestReviews"])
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
    let checks = latest_runs(list(&v["statusCheckRollup"])).into_iter().filter_map(check).collect();
    let labels = list(&v["labels"]).iter().filter_map(|l| text(l, "name")).collect();
    let linked_issues = list(&v["closingIssuesReferences"])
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
fn check(c: &Value) -> Option<PrCheck> {
    let name = text(c, "name").or_else(|| text(c, "context"))?;
    let skipped = text(c, "conclusion").is_some_and(|s| s.eq_ignore_ascii_case("SKIPPED"));
    let state = match check_passed(c) {
        _ if skipped => PrCheckState::Skipped,
        Some(true) => PrCheckState::Passed,
        Some(false) => PrCheckState::Failed,
        None => PrCheckState::Pending,
    };
    Some(PrCheck { name, state, url: text(c, "detailsUrl").or_else(|| text(c, "targetUrl")) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_gh_pr_view_json() {
        let v = json!({
            "body": "Adds the soup timer.\n",
            "baseRefName": "main",
            "headRefName": "feat/soup-timer",
            "reviewDecision": "CHANGES_REQUESTED",
            "latestReviews": [
                {"author": {"login": "ada"}, "state": "APPROVED"},
                {"author": {"login": "bob"}, "state": "CHANGES_REQUESTED"},
                {"author": {"login": "cy"}, "state": "SOMETHING_NEW"}
            ],
            "statusCheckRollup": [
                {"__typename": "CheckRun", "name": "test", "workflowName": "CI", "status": "COMPLETED", "conclusion": "FAILURE", "detailsUrl": "https://example.test/run/1", "startedAt": "2026-11-13T08:50:22Z"},
                {"__typename": "CheckRun", "name": "test", "workflowName": "CI", "status": "COMPLETED", "conclusion": "CANCELLED", "startedAt": "2026-11-13T08:40:00Z"},
                {"__typename": "CheckRun", "name": "lint", "workflowName": "CI", "status": "IN_PROGRESS", "conclusion": ""},
                {"__typename": "CheckRun", "name": "docs", "workflowName": "CI", "status": "COMPLETED", "conclusion": "SKIPPED"},
                {"__typename": "StatusContext", "context": "deploy/preview", "state": "SUCCESS", "targetUrl": "https://example.test/deploy"}
            ],
            "labels": [{"name": "kitchen"}, {"name": "timer"}],
            "closingIssuesReferences": [
                {"number": 12, "title": "Soup boils over", "url": "https://github.com/acme/soup/issues/12", "repository": {"name": "soup", "owner": {"login": "acme"}}},
                {"number": 13, "title": "", "url": "https://github.com/acme/soup/issues/13"}
            ]
        });
        let d = parse_details(&v);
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
                PrCheck { name: "test".into(), state: PrCheckState::Failed, url: Some("https://example.test/run/1".into()) },
                PrCheck { name: "lint".into(), state: PrCheckState::Pending, url: None },
                PrCheck { name: "docs".into(), state: PrCheckState::Skipped, url: None },
                PrCheck { name: "deploy/preview".into(), state: PrCheckState::Passed, url: Some("https://example.test/deploy".into()) },
            ]
        );
        assert_eq!(d.labels, vec!["kitchen", "timer"]);
        assert_eq!(d.linked_issues.len(), 2);
        assert_eq!(d.linked_issues[0].repo, Some(RepoId { owner: "acme".into(), name: "soup".into() }));
        assert_eq!(d.linked_issues[1].repo, None);
    }

    #[test]
    fn reads_an_empty_pr() {
        let d = parse_details(&json!({"body": "", "reviewDecision": "", "statusCheckRollup": null}));
        assert_eq!(d.body, "");
        assert_eq!(d.review_decision, None);
        assert!(d.checks.is_empty() && d.reviews.is_empty() && d.labels.is_empty() && d.linked_issues.is_empty());
    }

    #[test]
    fn missing_pr_messages() {
        assert!(not_found("gh pr view 9 --repo acme/soup: GraphQL: Could not resolve to a PullRequest with the number of 9."));
        assert!(!not_found("gh pr view 9: HTTP 502"));
    }
}
