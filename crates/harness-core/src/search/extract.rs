//! What the Search Index stores: Session Log Events, panel files, Shared Artifacts and Tasks
//! turned into document text. Pure: no database here.
//!
//! Messages: a `TurnStarted` is one user message. An agent message is a run of
//! `AgentMessageChunk`s of one Thread (not a subagent's), keyed by the first chunk's `seq` (the
//! message's identity, as the chat timeline builds it): the run goes on across Events that add no
//! row to that Thread's timeline (usage, a tool call update, a subagent's text, other Threads) and
//! ends at one that does (a prompt, a thought, a tool call, a notice, a permission request).
//! Tool calls, thoughts and subagent text are not indexed.

use std::collections::BTreeMap;

use crate::api::{Event, EventKind, SearchKind, ThreadId};

/// Most bytes of text kept from one file (panel, Shared Artifact, Task).
pub const MAX_FILE_BYTES: usize = 1_000_000;

/// A document kind as stored in the `docs.kind` column.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Kind {
    Session,
    UserMessage,
    AgentMessage,
    Panel,
    SharedArtifact,
    Task,
}

impl Kind {
    pub const ALL: [Kind; 6] = [Kind::Session, Kind::UserMessage, Kind::AgentMessage, Kind::Panel, Kind::SharedArtifact, Kind::Task];

    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Session => "session",
            Kind::UserMessage => "user_message",
            Kind::AgentMessage => "agent_message",
            Kind::Panel => "panel",
            Kind::SharedArtifact => "shared_artifact",
            Kind::Task => "task",
        }
    }

    pub fn parse(s: &str) -> Option<Kind> {
        Kind::ALL.into_iter().find(|k| k.as_str() == s)
    }

    pub fn search_kind(self) -> SearchKind {
        match self {
            Kind::Session => SearchKind::Session,
            Kind::UserMessage => SearchKind::UserMessage,
            Kind::AgentMessage => SearchKind::AgentMessage,
            Kind::Panel => SearchKind::Panel,
            Kind::SharedArtifact => SearchKind::SharedArtifact,
            Kind::Task => SearchKind::Task,
        }
    }
}

/// What one Event does to the message documents of its Session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Op {
    /// A new user or agent message keyed by `seq`.
    New { kind: Kind, seq: u64, thread_id: Option<ThreadId>, ts_ms: i64, text: String },
    /// More text for the open agent message of the Thread, keyed by its first chunk's `seq`.
    Append { seq: u64, text: String },
    /// The Session's title changed (`SessionInfoUpdated`).
    TitleChanged,
}

/// Open agent messages, per Thread: the `seq` of each one's first chunk. Kept between batches
/// (stored with the Session's read offset), so a message split across batches stays one document.
pub type Runs = BTreeMap<ThreadId, u64>;

/// Feeds one Event; returns what it changes.
pub fn feed(runs: &mut Runs, ev: &Event) -> Option<Op> {
    let thread = ev.thread_id.clone();
    match &ev.kind {
        EventKind::AgentMessageChunk { text, parent_tool_call_id: None } => {
            let key = thread.clone().unwrap_or_default();
            match runs.get(&key) {
                Some(seq) => Some(Op::Append { seq: *seq, text: text.clone() }),
                None => {
                    runs.insert(key, ev.seq);
                    Some(Op::New { kind: Kind::AgentMessage, seq: ev.seq, thread_id: thread, ts_ms: ev.ts_ms, text: text.clone() })
                }
            }
        }
        EventKind::TurnStarted { text, .. } => {
            runs.remove(&thread.clone().unwrap_or_default());
            Some(Op::New { kind: Kind::UserMessage, seq: ev.seq, thread_id: thread, ts_ms: ev.ts_ms, text: text.clone() })
        }
        EventKind::SessionInfoUpdated { .. } => Some(Op::TitleChanged),
        kind => {
            if ends_run(kind) {
                runs.remove(&thread.unwrap_or_default());
            }
            None
        }
    }
}

/// Whether the Event adds a row to its Thread's timeline, so later agent text starts a new message.
fn ends_run(kind: &EventKind) -> bool {
    match kind {
        EventKind::AgentThoughtChunk { parent_tool_call_id, .. } => parent_tool_call_id.is_none(),
        EventKind::ToolCall { parent_tool_call_id, .. } => parent_tool_call_id.is_none(),
        EventKind::TurnEnded { .. }
        | EventKind::WorkspaceChanged { .. }
        | EventKind::FrontendToolOutput { .. }
        | EventKind::AgentNotice { .. }
        | EventKind::GitCommitted { .. }
        | EventKind::GitPushed { .. }
        | EventKind::Error { .. }
        | EventKind::PermissionRequested { .. }
        | EventKind::PermissionRuleAdded { .. } => true,
        _ => false,
    }
}

/// One message document of a log, for tests and the golden snapshot.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LogDoc {
    pub kind: Kind,
    pub seq: u64,
    pub thread_id: Option<ThreadId>,
    pub text: String,
}

/// The message documents of a whole log, as the indexer builds them.
pub fn log_docs(events: impl IntoIterator<Item = Event>) -> Vec<LogDoc> {
    let mut runs = Runs::new();
    let mut docs: Vec<LogDoc> = Vec::new();
    for ev in events {
        match feed(&mut runs, &ev) {
            Some(Op::New { kind, seq, thread_id, text, .. }) => docs.push(LogDoc { kind, seq, thread_id, text }),
            Some(Op::Append { seq, text }) => {
                if let Some(d) = docs.iter_mut().rev().find(|d| d.seq == seq) {
                    d.text.push_str(&text);
                }
            }
            Some(Op::TitleChanged) | None => {}
        }
    }
    docs
}

/// The searchable text of a panel file, by its extension (`.md`, `.html`, `.json`); `None` for
/// other files. At most `MAX_FILE_BYTES` of the input are read.
pub fn panel_text(name: &str, content: &str) -> Option<String> {
    let content = cap(content);
    if name.ends_with(".md") {
        Some(content.to_owned())
    } else if name.ends_with(".html") {
        Some(strip_html(content))
    } else if name.ends_with(".json") {
        // A cut file is not valid JSON: its strings are taken one by one.
        Some(match serde_json::from_str::<serde_json::Value>(content) {
            Ok(v) => json_strings(&v),
            Err(_) => String::new(),
        })
    } else {
        None
    }
}

/// `s` without U+0001 and U+0002: the query marks hits with them (`query::ranges`), so stored
/// text must not hold them. Every text the index stores goes through this.
pub fn clean(s: &str) -> std::borrow::Cow<'_, str> {
    if s.contains(['\u{1}', '\u{2}']) { s.replace(['\u{1}', '\u{2}'], "").into() } else { s.into() }
}

/// `s` cut to `MAX_FILE_BYTES` at a char boundary.
pub fn cap(s: &str) -> &str {
    if s.len() <= MAX_FILE_BYTES { s } else { &s[..s.floor_char_boundary(MAX_FILE_BYTES)] }
}

/// The text of an HTML document: tags removed, `script` and `style` content dropped, character
/// references decoded (`html::decode_entities`), whitespace runs folded.
pub fn strip_html(html: &str) -> String {
    let mut out = String::with_capacity(html.len() / 2);
    let lower = html.to_ascii_lowercase();
    let mut i = 0;
    while i < html.len() {
        let rest = &html[i..];
        if rest.starts_with('<') {
            let lrest = &lower[i..];
            let skip_to = if lrest.starts_with("<script") {
                lower[i..].find("</script").map(|p| i + p)
            } else if lrest.starts_with("<style") {
                lower[i..].find("</style").map(|p| i + p)
            } else if lrest.starts_with("<!--") {
                lower[i..].find("-->").map(|p| i + p + 3)
            } else {
                None
            };
            if let Some(j) = skip_to {
                i = j;
                if !html[i..].starts_with('<') {
                    continue;
                }
            }
            match html[i..].find('>') {
                Some(end) => {
                    i += end + 1;
                    out.push(' ');
                }
                None => break,
            }
        } else {
            let next = rest.find('<').unwrap_or(rest.len());
            out.push_str(&crate::html::decode_entities(&rest[..next]));
            i += next;
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The string values of a JSON document, one per line; keys and the values of `type`, `id`
/// and `icon` (structure, not text) are left out.
pub fn json_strings(v: &serde_json::Value) -> String {
    fn walk(v: &serde_json::Value, out: &mut Vec<String>) {
        match v {
            serde_json::Value::String(s) if !s.trim().is_empty() => out.push(s.clone()),
            serde_json::Value::Array(a) => a.iter().for_each(|x| walk(x, out)),
            serde_json::Value::Object(o) => {
                for (k, x) in o {
                    if !matches!(k.as_str(), "type" | "id" | "icon") {
                        walk(x, out);
                    }
                }
            }
            _ => {}
        }
    }
    let mut out = Vec::new();
    walk(v, &mut out);
    out.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::EVENT_SCHEMA_VERSION;

    fn ev(seq: u64, thread: &str, kind: EventKind) -> Event {
        Event { v: EVENT_SCHEMA_VERSION, seq, session_id: "s".into(), thread_id: Some(thread.into()), ts_ms: seq as i64, kind }
    }

    fn chunk(text: &str) -> EventKind {
        EventKind::AgentMessageChunk { text: text.into(), parent_tool_call_id: None }
    }

    fn turn(text: &str) -> EventKind {
        EventKind::TurnStarted {
            turn_id: "t".into(),
            text: text.into(),
            attachments: vec![],
            context: None,
            origin: None,
            voice: vec![],
            voice_timelines: vec![],
        }
    }

    #[test]
    fn a_run_of_chunks_is_one_message_keyed_by_its_first_seq() {
        let docs = log_docs([
            ev(0, "m", turn("where is the port")),
            ev(1, "m", chunk("It binds ")),
            ev(2, "m", EventKind::UsageUpdated { usage: serde_json::json!({}), used: Some(1), size: Some(2) }),
            ev(3, "m", chunk("to 8787.")),
            ev(4, "m", EventKind::AgentThoughtChunk { text: "thinking".into(), parent_tool_call_id: None }),
            ev(5, "m", chunk("Done.")),
        ]);
        let got: Vec<_> = docs.iter().map(|d| (d.kind, d.seq, d.text.as_str())).collect();
        assert_eq!(got, [(Kind::UserMessage, 0, "where is the port"), (Kind::AgentMessage, 1, "It binds to 8787."), (Kind::AgentMessage, 5, "Done.")]);
    }

    #[test]
    fn subagent_text_and_thoughts_are_not_indexed_and_threads_are_apart() {
        let docs = log_docs([
            ev(0, "m", chunk("main ")),
            ev(1, "m", EventKind::AgentMessageChunk { text: "sub".into(), parent_tool_call_id: Some("task".into()) }),
            ev(2, "side", chunk("side text")),
            ev(3, "m", chunk("more")),
            ev(4, "m", EventKind::AgentThoughtChunk { text: "secret".into(), parent_tool_call_id: Some("task".into()) }),
        ]);
        let got: Vec<_> = docs.iter().map(|d| (d.seq, d.thread_id.clone().unwrap_or_default(), d.text.as_str())).collect();
        assert_eq!(got, [(0, "m".to_owned(), "main more"), (2, "side".to_owned(), "side text")]);
    }

    #[test]
    fn a_run_split_across_batches_continues_from_the_kept_runs() {
        let mut runs = Runs::new();
        assert!(matches!(feed(&mut runs, &ev(7, "m", chunk("a"))), Some(Op::New { seq: 7, .. })));
        // The next batch starts with only `runs` kept.
        let mut kept: Runs = serde_json::from_str(&serde_json::to_string(&runs).unwrap()).unwrap();
        assert_eq!(feed(&mut kept, &ev(8, "m", chunk("b"))), Some(Op::Append { seq: 7, text: "b".into() }));
    }

    #[test]
    fn html_loses_tags_scripts_and_styles() {
        let html = "<html><head><style>.a{color:red}</style><script>var port = 1;</script></head><body><h1>Port&nbsp;map</h1><!-- note --><p>a &amp; b</p></body></html>";
        assert_eq!(strip_html(html), "Port map a & b");
        // Every character reference, numeric ones too, not only a fixed few.
        assert_eq!(strip_html("<p>caf&#233; &#x2192; port&ndash;map &hellip; it&rsquo;s</p>"), "café → port–map … it’s");
    }

    #[test]
    fn json_keeps_string_values_only() {
        let v: serde_json::Value =
            serde_json::json!({"root": {"type": "column", "id": "x", "children": [{"type": "text", "text": "Ports"}, {"value": 3, "label": "In use"}]}});
        assert_eq!(json_strings(&v), "Ports\nIn use");
    }

    #[test]
    fn file_text_is_capped_at_one_megabyte() {
        let big = format!("{}é", "a".repeat(MAX_FILE_BYTES - 1));
        let text = panel_text("big.md", &big).unwrap();
        assert_eq!(text.len(), MAX_FILE_BYTES - 1);
        assert!(panel_text("x.txt", "hi").is_none());
    }
}
