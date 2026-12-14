//! The Linear Primitives: `linear_get` and `linear_search` (read only). Always listed; without a
//! key, or with the Agent tools turned off in Settings, they say so.

use std::sync::Arc;

use serde_json::{Value, json};

use crate::api::{LinearIssue, LinearIssueEntry, ThreadId};
use crate::linear::{Linear, cap_description, issue_key};
use crate::session::Session;

pub(super) const NOT_CONNECTED: &str = "Linear is not connected or turned off: the user can add a key in Settings > Integrations.";
/// The most issues one `linear_get` reads.
const MAX_KEYS: usize = 25;
/// The most characters of a description in a `linear_search` result, to keep the answer short;
/// `linear_get` gives the whole description.
const SEARCH_DESCRIPTION_MAX: usize = 300;

/// The answer when the tools may not run now; None when they may.
async fn gate(linear: &Linear) -> Option<&'static str> {
    (!linear.settings().agent_tools || !linear.has_key().await).then_some(NOT_CONNECTED)
}

/// The issue key of a Linear issue URL (`https://linear.app/<workspace>/issue/HAR-12/<slug>`).
fn key_of_url(url: &str) -> Option<String> {
    let rest = url.trim().strip_prefix("https://linear.app/")?;
    let mut parts = rest.split(['/', '?', '#']);
    parts.next()?;
    (parts.next()? == "issue").then_some(())?;
    issue_key(parts.next()?)
}

fn strings(args: &Value, k: &str) -> Vec<String> {
    args.get(k).and_then(Value::as_array).map_or(&[][..], Vec::as_slice).iter().filter_map(Value::as_str).map(str::to_owned).collect()
}

pub(super) async fn run_linear_get(session: &Arc<Session>, _: &ThreadId, args: &Value) -> anyhow::Result<String> {
    let linear = &session.shared().linear;
    if let Some(no) = gate(linear).await {
        return Ok(no.to_owned());
    }
    let mut keys: Vec<String> = strings(args, "keys");
    for url in strings(args, "urls") {
        keys.push(key_of_url(&url).ok_or_else(|| anyhow::anyhow!("not a Linear issue URL: {url}"))?);
    }
    anyhow::ensure!(!keys.is_empty(), "give `keys` or `urls`");
    anyhow::ensure!(keys.len() <= MAX_KEYS, "at most {MAX_KEYS} issues at once");
    let entries = linear.lookup(&keys).await?;
    let out: Vec<Value> = keys
        .iter()
        .zip(entries)
        .map(|(k, e)| match e {
            LinearIssueEntry::Found { issue } => compact(&issue, None),
            LinearIssueEntry::Missing => json!({ "key": k, "status": "missing" }),
            LinearIssueEntry::NoAccess => json!({ "key": k, "status": "no_access" }),
        })
        .collect();
    Ok(serde_json::to_string(&out)?)
}

pub(super) async fn run_linear_search(session: &Arc<Session>, _: &ThreadId, args: &Value) -> anyhow::Result<String> {
    let linear = &session.shared().linear;
    if let Some(no) = gate(linear).await {
        return Ok(no.to_owned());
    }
    let query = args.get("query").and_then(Value::as_str).ok_or_else(|| anyhow::anyhow!("query is required (empty: the user's open assigned issues)"))?;
    let issues = linear.search(Some(query).filter(|q| !q.trim().is_empty())).await?;
    Ok(serde_json::to_string(&issues.iter().map(|i| compact(i, Some(SEARCH_DESCRIPTION_MAX))).collect::<Vec<_>>())?)
}

/// An issue without empty fields; its description cut to `description_max` characters if set.
fn compact(i: &LinearIssue, description_max: Option<usize>) -> Value {
    let mut v = json!({
        "key": i.identifier,
        "title": i.title,
        "url": i.url,
        "state": i.state.name,
        "state_type": i.state.kind,
        "team": i.team.key,
        "updated_at": i.updated_at,
    });
    let o = v.as_object_mut().expect("object");
    if i.priority > 0 {
        o.insert("priority".into(), json!(i.priority_label));
    }
    if let Some(a) = &i.assignee {
        o.insert("assignee".into(), json!(a));
    }
    if let Some(p) = &i.project {
        o.insert("project".into(), json!(p));
    }
    if !i.labels.is_empty() {
        o.insert("labels".into(), json!(i.labels.iter().map(|l| &l.name).collect::<Vec<_>>()));
    }
    if let Some(d) = &i.description {
        o.insert("description".into(), json!(description_max.map_or_else(|| d.clone(), |max| cap_description(d, max))));
    }
    if let Some(p) = &i.parent {
        o.insert("parent".into(), json!(p.identifier));
    }
    for (name, refs) in [("children", &i.children), ("blocks", &i.blocks), ("blocked_by", &i.blocked_by)] {
        if !refs.is_empty() {
            o.insert(name.into(), json!(refs.iter().map(|r| &r.identifier).collect::<Vec<_>>()));
        }
    }
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_keys_from_issue_urls() {
        assert_eq!(key_of_url("https://linear.app/harness/issue/HAR-12/make-chips"), Some("HAR-12".into()));
        assert_eq!(key_of_url("https://linear.app/harness/issue/ops-3?x=1"), Some("OPS-3".into()));
        assert_eq!(key_of_url("https://linear.app/harness/project/x-1"), None);
        assert_eq!(key_of_url("https://example.com/harness/issue/HAR-1"), None);
    }

    #[tokio::test]
    async fn answers_not_connected_without_a_key_or_when_turned_off() {
        let dir = tempfile::tempdir().unwrap();
        let (l, seen) = crate::linear::tests::linear(dir.path(), None, None);
        assert_eq!(gate(&l).await, Some(NOT_CONNECTED));
        let (l, _) = crate::linear::tests::linear(dir.path(), Some("lin_api_x"), None);
        assert_eq!(gate(&l).await, None);
        std::fs::write(dir.path().join("linear.json"), r#"{"agent_tools": false}"#).unwrap();
        assert_eq!(gate(&l).await, Some(NOT_CONNECTED));
        assert!(seen.lock().is_empty());
    }

    #[test]
    fn compact_drops_empty_fields() {
        let mut i = crate::linear::tests::issue("HAR-1");
        i.priority = 0;
        let v = compact(&i, None);
        assert_eq!(v["key"], "HAR-1");
        assert_eq!(v["state_type"], "started");
        assert!(v.get("priority").is_none() && v.get("assignee").is_none() && v.get("labels").is_none());
        assert!(["parent", "children", "blocks", "blocked_by"].iter().all(|f| v.get(f).is_none()));
    }

    #[test]
    fn compact_gives_relations_as_keys() {
        let r = |k: &str| crate::api::LinearIssueRef { identifier: k.into(), url: format!("https://linear.app/h/issue/{k}"), title: k.into() };
        let mut i = crate::linear::tests::issue("HAR-1");
        (i.parent, i.children, i.blocks, i.blocked_by) = (Some(r("HAR-9")), vec![r("HAR-2"), r("HAR-3")], vec![r("HAR-5")], vec![r("OPS-7")]);
        let v = compact(&i, None);
        assert_eq!(
            (&v["parent"], &v["children"], &v["blocks"], &v["blocked_by"]),
            (&json!("HAR-9"), &json!(["HAR-2", "HAR-3"]), &json!(["HAR-5"]), &json!(["OPS-7"]))
        );
    }

    #[test]
    fn search_results_cut_the_description_get_keeps_it() {
        let mut i = crate::linear::tests::issue("HAR-1");
        i.description = Some("a".repeat(2000));
        assert_eq!(compact(&i, None)["description"].as_str().unwrap().chars().count(), 2000);
        let cut = compact(&i, Some(SEARCH_DESCRIPTION_MAX));
        let d = cut["description"].as_str().unwrap();
        assert_eq!(d.chars().count(), SEARCH_DESCRIPTION_MAX);
        assert!(d.ends_with('…'));
    }
}
