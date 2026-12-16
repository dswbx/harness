//! PR details for a PR preview (one GraphQL query): description, branches, reviews, every check, labels and linked issues.

use serde_json::{Value, json};

use super::client::{graphql_data, graphql_raw};
use super::pr::{check_passed, latest_runs};
use crate::api::{PrCheck, PrCheckState, PrDetails, PrLinkedIssue, PrRefKey, PrReview, PrReviewDecision, PrReviewState, RepoId};

const QUERY: &str = "query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { \
pullRequest(number: $number) { body baseRefName headRefName reviewDecision \
latestReviews(first: 50) { nodes { author { login } state } } labels(first: 50) { nodes { name } } \
closingIssuesReferences(first: 50) { nodes { number title url repository { name owner { login } } } } \
commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes { \
... on CheckRun { name status conclusion detailsUrl startedAt checkSuite { workflowRun { workflow { name } } } } \
... on StatusContext { context state targetUrl createdAt } } } } } } } } } }";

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
    let checks = latest_runs(nodes(&v["commits"]["nodes"][0]["commit"]["statusCheckRollup"]["contexts"])).into_iter().filter_map(check).collect();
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
                PrCheck { name: "test".into(), state: PrCheckState::Failed, url: Some("https://example.test/run/1".into()) },
                PrCheck { name: "lint".into(), state: PrCheckState::Pending, url: None },
                PrCheck { name: "docs".into(), state: PrCheckState::Skipped, url: None },
                PrCheck { name: "deploy/preview".into(), state: PrCheckState::Passed, url: Some("https://example.test/deploy".into()) },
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
