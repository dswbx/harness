//! Linear issues by key and search, cached for all Sessions (like `github/refs.rs`).

use parking_lot::Mutex;
use std::collections::HashMap;
use std::fmt::Write;
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::future::{BoxFuture, FutureExt, Shared};
use serde_json::{Value, json};

use super::client::{graphql, graphql_data, graphql_raw};
use crate::api::{HarnessError, LinearIssue, LinearIssueEntry, LinearIssueRef, LinearLabel, LinearState, LinearStateType, LinearTeam};

pub(super) const OPEN_TTL: Duration = Duration::from_secs(60);
pub(super) const DONE_TTL: Duration = Duration::from_secs(24 * 3600);
pub(super) const MISSING_TTL: Duration = Duration::from_secs(10 * 60);
/// The most characters of a description that are kept: in practice the whole description (for
/// `linear_get`), only a safety cap. Frontends show a few lines of it.
const DESCRIPTION_MAX: usize = 20_000;
/// The most issues a search returns.
const SEARCH_LIMIT: usize = 25;

/// The most sub-issues and relations (each way) read per issue; `FIELDS` asks for as many. Search
/// shares the fields, so its results fill the cache the same as lookups. 20, not more: Linear
/// limits a query to 10 000 points and a lookup batches up to 25 issues, so each connection
/// multiplies the cost (50 each was about 9 300 points).
const RELATIONS_MAX: usize = 20;

/// The issue fields the Harness reads, on `Issue` and `IssueSearchResult`. Relations of the type
/// `blocks` are kept: `relations` are the issues this one blocks, `inverseRelations` those that
/// block it.
const FIELDS: &str = concat!(
    "identifier title url priority priorityLabel updatedAt description state { name type color } assignee { name } ",
    "project { name } projectMilestone { name } estimate team { key name issueEstimationType } labels(first: 10) { nodes { name color } } parent { identifier url title } ",
    "children(first: 20) { nodes { identifier url title } } ",
    "relations(first: 20) { nodes { type relatedIssue { identifier url title } } } ",
    "inverseRelations(first: 20) { nodes { type issue { identifier url title } } }"
);

/// One looked-up key: an `Err` is a failure for that key alone (not cached).
pub(super) type KeyResult = Result<LinearIssueEntry, HarnessError>;
type Found = Arc<HashMap<String, KeyResult>>;
/// A lookup in flight; later lookups of the same issues wait for it.
type Batch = Shared<BoxFuture<'static, Result<Found, HarnessError>>>;
/// Fetches issues by key (valid, uppercase) with the API key; one result per key, in order.
pub(super) type Fetch = Arc<dyn Fn(String, Vec<String>) -> BoxFuture<'static, anyhow::Result<Vec<KeyResult>>> + Send + Sync>;

#[derive(Default)]
struct Cache {
    entries: HashMap<String, (Instant, LinearIssueEntry)>,
    inflight: HashMap<String, Batch>,
    /// Goes up when the cache is cleared (a new key): fetches started before do not fill it.
    generation: u64,
}

impl Cache {
    fn fresh(&self, k: &str) -> Option<&LinearIssueEntry> {
        let (at, e) = self.entries.get(k)?;
        (at.elapsed() < ttl(e)).then_some(e)
    }
}

pub(super) struct Issues {
    cache: Arc<Mutex<Cache>>,
    fetch: Fetch,
}

impl Default for Issues {
    fn default() -> Self {
        Self::with_fetch(Arc::new(|key, keys| fetch_lookup(key, keys).boxed()))
    }
}

impl Issues {
    pub(super) fn with_fetch(fetch: Fetch) -> Self {
        Self { cache: Default::default(), fetch }
    }

    /// Drops every cached issue and lets running fetches finish without filling the cache.
    pub(super) fn clear(&self) {
        let mut c = self.cache.lock();
        c.entries.clear();
        c.inflight.clear();
        c.generation += 1;
    }

    /// Issues in the order of `keys`, from the cache or one GraphQL call for the rest. An invalid key
    /// is `Missing`. Fails when one key failed (the others are cached).
    pub(super) async fn lookup(&self, api_key: &str, keys: &[String]) -> anyhow::Result<Vec<LinearIssueEntry>> {
        let keys: Vec<Option<String>> = keys.iter().map(|k| issue_key(k)).collect();
        let mut out = vec![LinearIssueEntry::Missing; keys.len()];
        let mut batches = vec![];
        {
            let mut c = self.cache.lock();
            let mut missing: Vec<String> = vec![];
            for (i, k) in keys.iter().enumerate() {
                let Some(k) = k else { continue };
                if let Some(e) = c.fresh(k) {
                    out[i] = e.clone();
                } else if let Some(b) = c.inflight.get(k) {
                    batches.push(b.clone());
                } else if !missing.contains(k) {
                    missing.push(k.clone());
                }
            }
            if !missing.is_empty() {
                batches.push(self.start_fetch(api_key, missing, &mut c));
            }
        }
        for b in batches {
            let found = b.await.map_err(|e| crate::error::coded(e.code, e.message))?;
            for (i, k) in keys.iter().enumerate() {
                match k.as_ref().and_then(|k| found.get(k)) {
                    Some(Ok(e)) => out[i] = e.clone(),
                    Some(Err(e)) => return Err(crate::error::coded(e.code, e.message.clone())),
                    None => {}
                }
            }
        }
        Ok(out)
    }

    /// Runs the fetch as its own task, so it fills the cache even when the caller goes away.
    fn start_fetch(&self, api_key: &str, keys: Vec<String>, c: &mut Cache) -> Batch {
        let fetch = (self.fetch)(api_key.to_owned(), keys.clone());
        let cache = self.cache.clone();
        let generation = c.generation;
        let task_keys = keys.clone();
        let task = tokio::spawn(async move {
            // Declared before the lock, so on a panic it runs after the lock is released.
            let mut guard = Inflight { cache: cache.clone(), generation, keys: Some(task_keys.clone()) };
            let result = fetch.await;
            let mut c = cache.lock();
            guard.release(&mut c);
            // A failure is not cached: the next lookup asks again (the backoff is in the Frontend).
            let entries = result.map_err(HarnessError::from)?;
            let found: HashMap<String, KeyResult> = task_keys.into_iter().zip(entries).collect();
            if c.generation == generation {
                let now = Instant::now();
                for (k, e) in &found {
                    if let Ok(e) = e {
                        c.entries.insert(k.clone(), (now, e.clone()));
                    }
                }
            }
            Ok(Arc::new(found))
        });
        let batch = async move { task.await.map_err(|e| HarnessError::from(anyhow::anyhow!("Linear lookup: {e}")))? }.boxed().shared();
        for k in keys {
            c.inflight.insert(k, batch.clone());
        }
        batch
    }

    /// Up to 25 issues: without `query` the user's open assigned issues (most recently updated
    /// first), with an issue key that issue, else Linear's text search. Fills the cache.
    pub(super) async fn search(&self, api_key: &str, query: Option<&str>) -> anyhow::Result<Vec<LinearIssue>> {
        let query = query.map(str::trim).filter(|q| !q.is_empty());
        if let Some(k) = query.and_then(issue_key) {
            let found = self.lookup(api_key, &[k]).await?;
            return Ok(found.into_iter().filter_map(|e| if let LinearIssueEntry::Found { issue } = e { Some(*issue) } else { None }).collect());
        }
        let generation = self.cache.lock().generation;
        let nodes = match query {
            None => {
                let q = format!(
                    "query {{ viewer {{ assignedIssues(first: {SEARCH_LIMIT}, orderBy: updatedAt, \
                     filter: {{ state: {{ type: {{ nin: [\"completed\", \"canceled\"] }} }} }}) {{ nodes {{ {FIELDS} }} }} }} }}"
                );
                graphql(api_key, &q, json!({})).await?["viewer"]["assignedIssues"]["nodes"].take()
            }
            Some(term) => {
                let q = format!("query($term: String!) {{ searchIssues(term: $term, first: {SEARCH_LIMIT}) {{ nodes {{ {FIELDS} }} }} }}");
                graphql(api_key, &q, json!({ "term": term })).await?["searchIssues"]["nodes"].take()
            }
        };
        let issues: Vec<LinearIssue> = nodes.as_array().map_or(&[][..], Vec::as_slice).iter().filter_map(issue_of).take(SEARCH_LIMIT).collect();
        let mut c = self.cache.lock();
        if c.generation == generation {
            let now = Instant::now();
            for i in &issues {
                c.entries.insert(i.identifier.to_uppercase(), (now, LinearIssueEntry::Found { issue: Box::new(i.clone()) }));
            }
        }
        drop(c);
        Ok(issues)
    }
}

/// Removes a fetch's keys from `inflight` once, also when the fetch panics.
struct Inflight {
    cache: Arc<Mutex<Cache>>,
    generation: u64,
    keys: Option<Vec<String>>,
}

impl Inflight {
    fn release(&mut self, c: &mut Cache) {
        if let Some(keys) = self.keys.take()
            && c.generation == self.generation
        {
            for k in &keys {
                c.inflight.remove(k);
            }
        }
    }
}

impl Drop for Inflight {
    fn drop(&mut self) {
        if self.keys.is_some() {
            let cache = self.cache.clone();
            self.release(&mut cache.lock());
        }
    }
}

/// How long a looked-up issue stays cached: an open one changes often, a done one hardly.
fn ttl(e: &LinearIssueEntry) -> Duration {
    match e {
        LinearIssueEntry::Found { issue } if matches!(issue.state.kind, LinearStateType::Completed | LinearStateType::Canceled) => DONE_TTL,
        LinearIssueEntry::Found { .. } => OPEN_TTL,
        LinearIssueEntry::Missing | LinearIssueEntry::NoAccess => MISSING_TTL,
    }
}

/// `k` as an issue key (`HAR-12`), uppercase; None when it is not one. Keys go into query text, so
/// only `^[A-Za-z][A-Za-z0-9_]{0,9}-[1-9]\d{0,8}$` passes.
pub(crate) fn issue_key(k: &str) -> Option<String> {
    let (team, number) = k.trim().split_once('-')?;
    let mut t = team.chars();
    let team_ok = t.next().is_some_and(|c| c.is_ascii_alphabetic()) && team.len() <= 10 && t.all(|c| c.is_ascii_alphanumeric() || c == '_');
    let number_ok = (1..=9).contains(&number.len()) && !number.starts_with('0') && number.bytes().all(|b| b.is_ascii_digit());
    (team_ok && number_ok).then(|| format!("{}-{number}", team.to_ascii_uppercase()))
}

async fn fetch_lookup(api_key: String, keys: Vec<String>) -> anyhow::Result<Vec<KeyResult>> {
    let mut found: HashMap<String, KeyResult> = HashMap::new();
    // When one issue is missing Linear may drop `data` as a whole: those named in errors are known,
    // the rest is asked again. Each round knows at least one more issue, or fails.
    loop {
        let todo: Vec<String> = keys.iter().filter(|k| !found.contains_key(k.as_str())).cloned().collect();
        let Some((query, aliases)) = lookup_query(&todo) else { break };
        let body = graphql_raw(&api_key, &query, json!({})).await?;
        found.extend(parse_lookup(&aliases, &body)?);
    }
    Ok(keys.iter().map(|k| issue_key(k).and_then(|k| found.remove(&k)).unwrap_or(Ok(LinearIssueEntry::Missing))).collect())
}

/// One query for all `keys`: `iN: issue(id: "KEY")` per valid key, uppercase, once each. Returns it
/// with the keys in alias order; None when no key is valid.
pub(super) fn lookup_query(keys: &[String]) -> Option<(String, Vec<String>)> {
    let mut aliases: Vec<String> = vec![];
    for k in keys.iter().filter_map(|k| issue_key(k)) {
        if !aliases.contains(&k) {
            aliases.push(k);
        }
    }
    if aliases.is_empty() {
        return None;
    }
    let mut q = String::from("query {");
    for (i, k) in aliases.iter().enumerate() {
        let _ = write!(q, " i{i}: issue(id: \"{k}\") {{ ...issue }}");
    }
    let _ = write!(q, " }} fragment issue on Issue {{ {FIELDS} }}");
    Some((q, aliases))
}

/// The issues of a lookup response by key. An issue in `data` wins over errors (an error on one of
/// its fields, e.g. its assignee, says nothing about the issue). Else an error on the issue itself
/// (path `[iN]`) classifies it: "not found" is `Missing`, forbidden `NoAccess`. Any other error
/// naming it (also one on a field) is a failure for that key. A `null` alias no error names is
/// `Missing`. Keys of a response without `data` that no error names are left out (ask again).
/// Fails when it knows no key.
pub(super) fn parse_lookup(aliases: &[String], body: &str) -> anyhow::Result<HashMap<String, KeyResult>> {
    let v: Value = serde_json::from_str(body)?;
    let data = &v["data"];
    let has_data = data.is_object();
    let alias = |i: usize| format!("i{i}");
    // Per alias index: what the errors say about it.
    let mut named: HashMap<usize, KeyResult> = HashMap::new();
    for e in v["errors"].as_array().map_or(&[][..], Vec::as_slice) {
        let path = e["path"].as_array().map_or(&[][..], Vec::as_slice);
        let Some(i) = path.first().and_then(Value::as_str).and_then(|p| p.strip_prefix('i')).and_then(|n| n.parse::<usize>().ok()) else { continue };
        if i >= aliases.len() || (has_data && !data[alias(i).as_str()].is_null()) {
            continue;
        }
        let entry = if path.len() == 1 { error_entry(e) } else { None };
        let result = entry.ok_or_else(|| {
            let msg = e["message"].as_str().unwrap_or("error");
            HarnessError::from(anyhow::anyhow!("Linear: {}: {msg}", aliases[i]))
        });
        // A classifying error wins over one that does not.
        if result.is_ok() || !named.contains_key(&i) {
            named.insert(i, result);
        }
    }
    let mut out = HashMap::new();
    for (i, k) in aliases.iter().enumerate() {
        let issue = if has_data { issue_of(&data[alias(i).as_str()]) } else { None };
        let result = match (issue, named.remove(&i)) {
            (Some(issue), _) => Ok(LinearIssueEntry::Found { issue: Box::new(issue) }),
            (None, Some(r)) => r,
            (None, None) if has_data => Ok(LinearIssueEntry::Missing),
            (None, None) => continue,
        };
        out.insert(k.clone(), result);
    }
    if out.is_empty() && !has_data {
        return Err(graphql_data(v).expect_err("no data"));
    }
    Ok(out)
}

/// What a GraphQL error on one issue says about it, when it says something.
fn error_entry(e: &Value) -> Option<LinearIssueEntry> {
    let msg = e["message"].as_str().unwrap_or_default().to_ascii_lowercase();
    let code = e["extensions"]["code"].as_str().unwrap_or_default().to_ascii_uppercase();
    let kind = e["extensions"]["type"].as_str().unwrap_or_default().to_ascii_lowercase();
    if code == "FORBIDDEN" || msg.contains("forbidden") || kind == "forbidden" {
        Some(LinearIssueEntry::NoAccess)
    } else if msg.contains("not found") || code == "NOT_FOUND" || code == "ENTITY_NOT_FOUND" {
        Some(LinearIssueEntry::Missing)
    } else {
        None
    }
}

fn s(v: &Value) -> Option<String> {
    v.as_str().map(str::to_owned)
}

/// An issue (or search result) node; None when it is not one.
pub(super) fn issue_of(v: &Value) -> Option<LinearIssue> {
    let st = &v["state"];
    Some(LinearIssue {
        identifier: s(&v["identifier"])?,
        title: s(&v["title"]).unwrap_or_default(),
        url: s(&v["url"])?,
        state: LinearState {
            name: s(&st["name"]).unwrap_or_default(),
            kind: serde_json::from_value(st["type"].clone()).unwrap_or(LinearStateType::Other),
            color: s(&st["color"]).unwrap_or_default(),
        },
        priority: v["priority"].as_f64().map_or(0, |p| p.clamp(0.0, 4.0) as u8),
        priority_label: s(&v["priorityLabel"]).unwrap_or_default(),
        assignee: s(&v["assignee"]["name"]),
        project: s(&v["project"]["name"]),
        milestone: s(&v["projectMilestone"]["name"]),
        estimate: v["estimate"].as_f64().map(|e| estimate_label(e, v["team"]["issueEstimationType"].as_str())),
        team: LinearTeam { key: s(&v["team"]["key"]).unwrap_or_default(), name: s(&v["team"]["name"]).unwrap_or_default() },
        labels: v["labels"]["nodes"]
            .as_array()
            .map_or(&[][..], Vec::as_slice)
            .iter()
            .filter_map(|l| Some(LinearLabel { name: s(&l["name"])?, color: s(&l["color"]).unwrap_or_default() }))
            .collect(),
        description: v["description"].as_str().map(|d| cap_description(d, DESCRIPTION_MAX)).filter(|d| !d.is_empty()),
        updated_at: s(&v["updatedAt"]).unwrap_or_default(),
        parent: issue_ref(&v["parent"]),
        children: refs(v, &v["children"], None),
        blocks: refs(v, &v["relations"], Some("relatedIssue")),
        blocked_by: refs(v, &v["inverseRelations"], Some("issue")),
    })
}

/// T-shirt sizes by their estimate value, as Linear stores them.
const T_SHIRT: [(f64, &str); 7] = [(1.0, "XS"), (2.0, "S"), (3.0, "M"), (5.0, "L"), (8.0, "XL"), (13.0, "XXL"), (21.0, "XXXL")];

/// Estimate `e` as the team shows it (`kind`: the team's `issueEstimationType`): a T-shirt size
/// for `tShirt` teams, else `N points` (`1 point`).
pub(super) fn estimate_label(e: f64, kind: Option<&str>) -> String {
    if kind == Some("tShirt")
        && let Some((_, size)) = T_SHIRT.iter().find(|(v, _)| *v == e)
    {
        return (*size).to_owned();
    }
    let n = if e.fract() == 0.0 { format!("{e:.0}") } else { format!("{e}") };
    if e == 1.0 { format!("{n} point") } else { format!("{n} points") }
}

fn issue_ref(v: &Value) -> Option<LinearIssueRef> {
    Some(LinearIssueRef { identifier: s(&v["identifier"])?, url: s(&v["url"])?, title: s(&v["title"]).unwrap_or_default() })
}

/// The issues of a connection, once each, without `issue` itself, at most `RELATIONS_MAX`. With
/// `relation` the nodes are relations: only `blocks` ones count, the issue is under that field.
fn refs(issue: &Value, conn: &Value, relation: Option<&str>) -> Vec<LinearIssueRef> {
    let mut out: Vec<LinearIssueRef> = vec![];
    for n in conn["nodes"].as_array().map_or(&[][..], Vec::as_slice) {
        let r = match relation {
            Some(field) if n["type"].as_str() == Some("blocks") => issue_ref(&n[field]),
            Some(_) => None,
            None => issue_ref(n),
        };
        if let Some(r) = r
            && issue["identifier"].as_str() != Some(r.identifier.as_str())
            && !out.iter().any(|o| o.identifier == r.identifier)
            && out.len() < RELATIONS_MAX
        {
            out.push(r);
        }
    }
    out
}

/// The description trimmed, at most `max` characters (a cut one ends in `…`).
pub(crate) fn cap_description(d: &str, max: usize) -> String {
    let d = d.trim();
    if d.chars().count() <= max {
        return d.to_owned();
    }
    let mut out: String = d.chars().take(max.saturating_sub(1)).collect();
    out.truncate(out.trim_end().len());
    out.push('…');
    out
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    pub(in crate::linear) fn issue(key: &str, kind: LinearStateType) -> LinearIssue {
        let team = key.split('-').next().unwrap_or_default().to_owned();
        LinearIssue {
            identifier: key.to_owned(),
            title: format!("Issue {key}"),
            url: format!("https://linear.app/harness/issue/{}", key.to_lowercase()),
            state: LinearState { name: "In Progress".into(), kind, color: "#f2c94c".into() },
            priority: 2,
            priority_label: "High".into(),
            assignee: None,
            project: None,
            milestone: None,
            estimate: None,
            team: LinearTeam { key: team, name: "Harness".into() },
            labels: vec![],
            description: None,
            updated_at: "2026-11-01T10:00:00Z".into(),
            parent: None,
            children: vec![],
            blocks: vec![],
            blocked_by: vec![],
        }
    }

    fn found(key: &str) -> LinearIssueEntry {
        LinearIssueEntry::Found { issue: Box::new(issue(key, LinearStateType::Started)) }
    }

    fn keys(k: &[&str]) -> Vec<String> {
        k.iter().map(|s| (*s).to_owned()).collect()
    }

    fn ids(entries: &[LinearIssueEntry]) -> Vec<Option<String>> {
        entries.iter().map(|e| if let LinearIssueEntry::Found { issue } = e { Some(issue.identifier.clone()) } else { None }).collect()
    }

    #[test]
    fn checks_issue_keys() {
        assert_eq!(issue_key("har-12"), Some("HAR-12".into()));
        assert_eq!(issue_key(" Ops_2-999999999 "), Some("OPS_2-999999999".into()));
        for bad in ["HAR-0", "HAR-012", "1AR-1", "HAR-", "-1", "HAR1", "ABCDEFGHIJK-1", "HAR-1234567890", "HA R-1", "HAR-1\"", "HÄR-1", "HAR-1-2"] {
            assert_eq!(issue_key(bad), None, "{bad}");
        }
    }

    #[test]
    fn builds_one_query_with_an_alias_per_issue() {
        let (q, aliases) = lookup_query(&keys(&["HAR-1", "ops-7", "har-1", "bad\"-1", "HAR-0"])).unwrap();
        assert_eq!(aliases, ["HAR-1", "OPS-7"]);
        assert!(q.starts_with("query { i0: issue(id: \"HAR-1\") { ...issue } i1: issue(id: \"OPS-7\") { ...issue } } fragment issue on Issue { identifier "));
        assert_eq!(lookup_query(&keys(&["nope", "x\"-1"])), None);
    }

    #[test]
    fn estimate_labels() {
        assert_eq!(estimate_label(3.0, Some("fibonacci")), "3 points");
        assert_eq!(estimate_label(1.0, None), "1 point");
        assert_eq!(estimate_label(0.0, Some("linear")), "0 points");
        assert_eq!(estimate_label(0.5, Some("linear")), "0.5 points");
        assert_eq!(estimate_label(3.0, Some("tShirt")), "M");
        assert_eq!(estimate_label(0.0, Some("tShirt")), "0 points");
        // Not a T-shirt value: the number.
        assert_eq!(estimate_label(4.0, Some("tShirt")), "4 points");
    }

    #[test]
    fn reads_milestone_and_estimate() {
        let v = json!({
            "identifier": "HAR-1", "url": "https://linear.app/harness/issue/HAR-1", "estimate": 2.0,
            "projectMilestone": { "name": "Beta" }, "team": { "key": "HAR", "name": "Harness", "issueEstimationType": "tShirt" }
        });
        let i = issue_of(&v).unwrap();
        assert_eq!((i.milestone.as_deref(), i.estimate.as_deref()), (Some("Beta"), Some("S")));
        let i = issue_of(&json!({ "identifier": "HAR-2", "url": "u" })).unwrap();
        assert_eq!((i.milestone, i.estimate), (None, None));
    }

    #[test]
    fn parses_lookup_with_missing_and_forbidden_issues() {
        let aliases = keys(&["HAR-1", "HAR-2", "OPS-3", "OPS-4"]);
        let body = json!({
            "data": {
                "i0": {
                    "identifier": "HAR-1", "title": "Chips", "url": "https://linear.app/harness/issue/HAR-1/chips", "priority": 2.0,
                    "priorityLabel": "High", "updatedAt": "2026-11-01T10:00:00Z", "description": "  Make **chips**.  ",
                    "state": { "name": "In Review", "type": "started", "color": "#0f783c" },
                    "assignee": { "name": "Ada" }, "project": null, "team": { "key": "HAR", "name": "Harness" },
                    "labels": { "nodes": [{ "name": "Bug", "color": "#eb5757" }] }
                },
                "i1": null, "i2": null, "i3": null
            },
            "errors": [
                { "message": "Entity not found: Issue", "path": ["i1"], "extensions": { "type": "invalid input" } },
                { "message": "Forbidden", "path": ["i2"], "extensions": { "code": "FORBIDDEN" } }
            ]
        });
        let got = parse_lookup(&aliases, &body.to_string()).unwrap();
        let Ok(LinearIssueEntry::Found { issue }) = &got["HAR-1"] else { panic!("{got:?}") };
        assert_eq!((issue.state.kind, issue.priority, issue.assignee.as_deref()), (LinearStateType::Started, 2, Some("Ada")));
        assert_eq!((issue.description.as_deref(), issue.labels.len(), issue.project.as_ref()), (Some("Make **chips**."), 1, None));
        assert_eq!(
            [&got["HAR-2"], &got["OPS-3"], &got["OPS-4"]],
            [&Ok(LinearIssueEntry::Missing), &Ok(LinearIssueEntry::NoAccess), &Ok(LinearIssueEntry::Missing)]
        );

        // Without `data`: what errors name is known, the rest is asked again.
        let body = json!({ "data": null, "errors": [{ "message": "Entity not found: Issue", "path": ["i1"] }] });
        let got = parse_lookup(&aliases, &body.to_string()).unwrap();
        assert_eq!(got.into_iter().collect::<Vec<_>>(), [("HAR-2".to_owned(), Ok(LinearIssueEntry::Missing))]);

        let err = json!({ "errors": [{ "message": "Rate limit exceeded" }] });
        assert!(parse_lookup(&aliases, &err.to_string()).unwrap_err().to_string().contains("Rate limit"));
    }

    #[test]
    fn a_field_error_does_not_hide_the_issue_and_other_errors_fail_the_key() {
        let aliases = keys(&["HAR-1", "HAR-2", "HAR-3", "HAR-4"]);
        let body = json!({
            "data": { "i0": { "identifier": "HAR-1", "url": "u", "assignee": null }, "i1": null, "i2": null, "i3": null },
            "errors": [
                // On a field of a found issue: the issue wins.
                { "message": "Entity not found: User", "path": ["i0", "assignee"] },
                // On a field of a null issue: says nothing about the issue.
                { "message": "Entity not found: User", "path": ["i1", "assignee"] },
                // On the issue, but not "not found" or forbidden.
                { "message": "Internal server error", "path": ["i2"] }
            ]
        });
        let got = parse_lookup(&aliases, &body.to_string()).unwrap();
        assert!(matches!(&got["HAR-1"], Ok(LinearIssueEntry::Found { .. })), "{got:?}");
        assert!(got["HAR-2"].as_ref().unwrap_err().message.contains("Entity not found: User"));
        assert!(got["HAR-3"].as_ref().unwrap_err().message.contains("Internal server error"));
        assert_eq!(got["HAR-4"], Ok(LinearIssueEntry::Missing));

        // A classifying error wins over another one on the same issue.
        let body = json!({
            "data": { "i0": null },
            "errors": [{ "message": "Oops", "path": ["i0"] }, { "message": "Entity not found: Issue", "path": ["i0"] }]
        });
        assert_eq!(parse_lookup(&keys(&["HAR-1"]), &body.to_string()).unwrap()["HAR-1"], Ok(LinearIssueEntry::Missing));
    }

    #[test]
    fn caps_the_description() {
        let long = "é".repeat(DESCRIPTION_MAX + 100);
        let cut = cap_description(&long, DESCRIPTION_MAX);
        assert_eq!(cut.chars().count(), DESCRIPTION_MAX);
        assert!(cut.ends_with('…'));
        assert_eq!(cap_description(&"a".repeat(300), 300), "a".repeat(300));
        let v = json!({ "identifier": "HAR-1", "url": "u", "description": "   " });
        assert_eq!(issue_of(&v).unwrap().description, None);
        // A long description is kept whole (`linear_get` gives all of it).
        let body = "word ".repeat(1000);
        let v = json!({ "identifier": "HAR-1", "url": "u", "description": body });
        assert_eq!(issue_of(&v).unwrap().description.as_deref(), Some(body.trim()));
    }

    #[test]
    fn the_fields_ask_for_relations_up_to_the_cap() {
        assert_eq!(FIELDS.matches(&format!("(first: {RELATIONS_MAX})")).count(), 3);
    }

    #[test]
    fn parses_parent_children_and_blocking_relations() {
        let r = |k: &str| json!({ "identifier": k, "url": format!("https://linear.app/h/issue/{k}"), "title": format!("T {k}") });
        let v = json!({
            "identifier": "HAR-1", "url": "u",
            "parent": r("HAR-9"),
            "children": { "nodes": [r("HAR-2"), r("HAR-3"), r("HAR-2"), { "identifier": "HAR-4" }] },
            "relations": { "nodes": [
                { "type": "blocks", "relatedIssue": r("HAR-5") },
                { "type": "related", "relatedIssue": r("HAR-6") },
                { "type": "blocks", "relatedIssue": r("HAR-5") },
                { "type": "blocks", "relatedIssue": r("HAR-1") }
            ] },
            "inverseRelations": { "nodes": [
                { "type": "blocks", "issue": r("OPS-7") },
                { "type": "duplicate", "issue": r("OPS-8") },
                { "type": "blocks", "issue": null }
            ] }
        });
        let i = issue_of(&v).unwrap();
        let keys = |rs: &[LinearIssueRef]| rs.iter().map(|r| r.identifier.clone()).collect::<Vec<_>>();
        let parent = i.parent.unwrap();
        assert_eq!((parent.identifier.as_str(), parent.url.as_str(), parent.title.as_str()), ("HAR-9", "https://linear.app/h/issue/HAR-9", "T HAR-9"));
        assert_eq!(keys(&i.children), ["HAR-2", "HAR-3"]);
        assert_eq!(keys(&i.blocks), ["HAR-5"]);
        assert_eq!(keys(&i.blocked_by), ["OPS-7"]);

        let many: Vec<Value> = (1..=60).map(|n| r(&format!("OPS-{n}"))).collect();
        let v = json!({ "identifier": "HAR-1", "url": "u", "children": { "nodes": many } });
        assert_eq!(issue_of(&v).unwrap().children.len(), RELATIONS_MAX);
    }

    #[test]
    fn parses_an_issue_without_relations() {
        for v in [
            json!({ "identifier": "HAR-1", "url": "u" }),
            json!({ "identifier": "HAR-1", "url": "u", "parent": null, "children": null, "relations": { "nodes": [] }, "inverseRelations": {} }),
        ] {
            let i = issue_of(&v).unwrap();
            assert_eq!((i.parent, i.children, i.blocks, i.blocked_by), (None, vec![], vec![], vec![]));
        }
    }

    /// An issue cached or sent before relations existed still loads.
    #[test]
    fn an_issue_without_relation_fields_deserializes() {
        let mut v = serde_json::to_value(issue("HAR-1", LinearStateType::Started)).unwrap();
        for f in ["parent", "children", "blocks", "blocked_by"] {
            v.as_object_mut().unwrap().remove(f);
        }
        assert_eq!(serde_json::from_value::<LinearIssue>(v).unwrap(), issue("HAR-1", LinearStateType::Started));
    }

    #[test]
    fn ttl_by_state_type() {
        let at = |kind| ttl(&LinearIssueEntry::Found { issue: Box::new(issue("HAR-1", kind)) });
        use LinearStateType::*;
        for k in [Triage, Backlog, Unstarted, Started, Other] {
            assert_eq!(at(k), OPEN_TTL, "{k:?}");
        }
        assert_eq!([at(Completed), at(Canceled)], [DONE_TTL, DONE_TTL]);
        assert_eq!([ttl(&LinearIssueEntry::Missing), ttl(&LinearIssueEntry::NoAccess)], [MISSING_TTL, MISSING_TTL]);
    }

    /// `packages/api`'s issue store reads the same file.
    #[test]
    fn ttl_matches_the_shared_constants() {
        let v: Value = serde_json::from_str(include_str!("../../../../packages/api/testdata/linear-ttl.json")).unwrap();
        assert_eq!(OPEN_TTL.as_secs(), v["openSecs"].as_u64().unwrap());
        assert_eq!(DONE_TTL.as_secs(), v["doneSecs"].as_u64().unwrap());
        assert_eq!(MISSING_TTL.as_secs(), v["missingSecs"].as_u64().unwrap());
    }

    #[tokio::test]
    async fn dedupes_and_caches_lookups() {
        let calls = Arc::new(Mutex::new(Vec::<Vec<String>>::new()));
        let seen = calls.clone();
        let issues = Issues::with_fetch(Arc::new(move |api_key: String, keys: Vec<String>| {
            assert_eq!(api_key, "lin_api_test");
            seen.lock().push(keys.clone());
            async move {
                tokio::time::sleep(Duration::from_millis(20)).await;
                Ok(keys.iter().map(|k| Ok(if k == "OPS-3" { LinearIssueEntry::Missing } else { found(k) })).collect())
            }
            .boxed()
        }));
        let key = "lin_api_test";
        let (first, second) = (keys(&["HAR-1", "har-2", "nope"]), keys(&["HAR-2", "OPS-3"]));
        let (a, b) = tokio::join!(issues.lookup(key, &first), issues.lookup(key, &second));
        assert_eq!(ids(&a.unwrap()), [Some("HAR-1".into()), Some("HAR-2".into()), None]);
        assert_eq!(ids(&b.unwrap()), [Some("HAR-2".into()), None]);
        assert_eq!(*calls.lock(), [keys(&["HAR-1", "HAR-2"]), keys(&["OPS-3"])]);

        let again = issues.lookup(key, &keys(&["OPS-3", "HAR-1"])).await.unwrap();
        assert_eq!(again, [LinearIssueEntry::Missing, found("HAR-1")]);
        assert_eq!(calls.lock().len(), 2);

        issues.clear();
        issues.lookup(key, &keys(&["HAR-1"])).await.unwrap();
        assert_eq!(calls.lock().len(), 3);
    }

    #[tokio::test]
    async fn failed_lookup_is_not_cached() {
        let n = Arc::new(AtomicUsize::new(0));
        let count = n.clone();
        let issues = Issues::with_fetch(Arc::new(move |_, _| {
            count.fetch_add(1, Ordering::SeqCst);
            async { Err(crate::error::auth_required("Linear: the API key was rejected")) }.boxed()
        }));
        let e = issues.lookup("k", &keys(&["HAR-1"])).await.unwrap_err();
        assert_eq!(crate::error::code_of(&e), Some(crate::api::ErrorCode::AuthRequired));
        assert!(issues.lookup("k", &keys(&["HAR-1"])).await.is_err());
        assert_eq!(n.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn a_failed_key_is_not_cached_the_others_are() {
        let calls = Arc::new(Mutex::new(Vec::<Vec<String>>::new()));
        let seen = calls.clone();
        let issues = Issues::with_fetch(Arc::new(move |_, keys: Vec<String>| {
            seen.lock().push(keys.clone());
            let out = keys.iter().map(|k| if k == "HAR-2" { Err(HarnessError::from(anyhow::anyhow!("Linear: HAR-2: oops"))) } else { Ok(found(k)) }).collect();
            async move { Ok(out) }.boxed()
        }));
        let e = issues.lookup("k", &keys(&["HAR-1", "HAR-2"])).await.unwrap_err();
        assert!(e.to_string().contains("oops"));
        // HAR-1 was cached; HAR-2 is asked again.
        assert_eq!(issues.lookup("k", &keys(&["HAR-1"])).await.unwrap(), [found("HAR-1")]);
        assert!(issues.lookup("k", &keys(&["HAR-2"])).await.is_err());
        assert_eq!(*calls.lock(), [keys(&["HAR-1", "HAR-2"]), keys(&["HAR-2"])]);
    }

    #[tokio::test]
    async fn a_panicked_lookup_does_not_stay_in_flight() {
        let n = Arc::new(AtomicUsize::new(0));
        let count = n.clone();
        let issues = Issues::with_fetch(Arc::new(move |_, keys: Vec<String>| {
            let first = count.fetch_add(1, Ordering::SeqCst) == 0;
            async move {
                assert!(!first, "fetch panics");
                Ok(keys.iter().map(|k| Ok(found(k))).collect())
            }
            .boxed()
        }));
        assert!(issues.lookup("k", &keys(&["HAR-1"])).await.is_err());
        assert!(issues.cache.lock().inflight.is_empty());
        assert_eq!(issues.lookup("k", &keys(&["HAR-1"])).await.unwrap(), [found("HAR-1")]);
        assert_eq!(n.load(Ordering::SeqCst), 2);
    }
}
