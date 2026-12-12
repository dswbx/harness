//! Agent-specific handling: the only place for it (ADR 0008 keeps the Harness strict ACP).
//!
//! An entry belongs here only when an Agent needs it to work right and ACP has no standard way.
//! Each one maps an Agent's own signal (a `_meta` namespace, a tool name) onto a generic field,
//! so Frontends never see Agent-specific data. Keep them small, say why each is vital, and remove
//! one when ACP covers it.

use serde_json::Value;

use crate::api::{BackgroundJob, EventKind, McpTool, ReadDetail, ToolDetail, ToolOp, ToolRef};

/// Host env vars removed before spawning any Agent.
pub fn stripped_env() -> Vec<String> {
    claude::stripped_env()
}

/// Env vars added when spawning any Agent. A Custom Agent's own env overrides them.
pub fn extra_env() -> Vec<(&'static str, &'static str)> {
    [claude::extra_env(), codex::extra_env()].concat()
}

/// The option catalog of a registry Agent: settings with a known env var (`agent-options.json`).
/// Custom Agents have none. ACP has no standard for Agent settings outside a Session.
pub fn catalog(registry_id: &str) -> Vec<crate::api::AgentOptionDef> {
    static CATALOG: std::sync::LazyLock<std::collections::BTreeMap<String, Vec<crate::api::AgentOptionDef>>> =
        std::sync::LazyLock::new(|| serde_json::from_str(include_str!("../agent-options.json")).unwrap_or_default());
    CATALOG.get(registry_id).cloned().unwrap_or_default()
}

/// The env var that moves a registry Agent's config folder (sign-in, history, settings), so each
/// Agent Account can have its own. `None`: accounts of this Agent are env-only. ACP has no
/// standard for it. Claude Code reads `CLAUDE_CONFIG_DIR`; codex-acp loads its config through
/// codex-core, whose `find_codex_home` reads `CODEX_HOME` (it must be an existing folder).
pub fn home_env(registry_id: &str) -> Option<&'static str> {
    match registry_id {
        "claude-acp" => Some("CLAUDE_CONFIG_DIR"),
        "codex-acp" => Some("CODEX_HOME"),
        _ => None,
    }
}

/// The config folder a registry Agent uses when `home_env` is not set (`~` is home).
pub fn default_home(registry_id: &str) -> Option<&'static str> {
    match registry_id {
        "claude-acp" => Some("~/.claude"),
        "codex-acp" => Some("~/.codex"),
        _ => None,
    }
}

/// Who an Agent Account is signed in as, read from the Agent's own config files. Only names
/// (email, organization, how it signs in) leave this function, never tokens or keys. `config_dir`:
/// the account's value of `home_env` (`None`: not set, the Agent's default folder); `user_home`:
/// the user's home folder. Blocking file reads: call it on the blocking pool. `None` when the files
/// are missing, too large or name no sign-in. ACP has no standard for it.
pub fn account_identity(registry_id: &str, config_dir: Option<&std::path::Path>, user_home: &std::path::Path) -> Option<crate::api::AccountIdentity> {
    let id = match registry_id {
        "claude-acp" => claude::identity(config_dir, user_home),
        "codex-acp" => codex::identity(&config_dir.map(std::path::Path::to_path_buf).unwrap_or_else(|| user_home.join(".codex"))),
        _ => None,
    }?;
    (id.email.is_some() || id.method.is_some()).then_some(id)
}

/// A JSON file of at most `cap` bytes; `None` when missing, larger or not JSON.
fn read_json(path: &std::path::Path, cap: u64) -> Option<Value> {
    use std::io::Read;
    let f = std::fs::File::open(path).ok()?;
    let meta = f.metadata().ok()?;
    if !meta.is_file() || meta.len() > cap {
        return None;
    }
    let mut buf = Vec::new();
    f.take(cap).read_to_end(&mut buf).ok()?;
    serde_json::from_slice(&buf).ok()
}

/// A short, non-empty display string out of a JSON value.
fn name_text(v: &Value) -> Option<String> {
    let t = v.as_str()?.trim();
    (!t.is_empty() && t.chars().count() <= 200).then(|| t.to_owned())
}

/// Fills generic event fields from an Agent's own signals in the raw ACP `session/update`.
pub fn adjust(update: &Value, kind: &mut EventKind) {
    claude::adjust(update, kind);
}

/// The value of an Agent's mode option that asks the user before every write, out of `values`.
/// Side Threads start in it (ADR 0018): in modes that auto-approve (Codex "agent", Claude
/// "acceptEdits"), writes never reach the Permission Policy. ACP has no standard for this.
pub fn asking_mode<'a>(values: &[&'a str]) -> Option<&'a str> {
    // Codex: "read-only" asks for edits and network; Claude: "default" ("Manual") always asks.
    ["read-only", "default"].into_iter().find_map(|m| values.iter().find(|v| **v == m).copied())
}

/// Whether a mode is the Agent's plan mode (Claude `plan`; Codex plans through its
/// `collaboration_mode` option, not the mode). Views read `ModeInfo.plan`, never the id. ACP has no standard for this.
pub fn is_plan_mode(mode_id: &str) -> bool {
    mode_id == "plan"
}

/// Whether an Agent's mode is one where the Agent itself decides what runs without asking the user
/// (Claude "auto" and "bypassPermissions", Codex "agent" and "agent-full-access"). In it the Agent
/// could run `git push` in a shell unasked, so a Harness MCP tool the Permission Policy would only
/// ask about by default is allowed too. ACP has no standard for this.
pub fn auto_mode(mode_id: &str) -> bool {
    matches!(mode_id, "auto" | "bypassPermissions" | "agent" | "agent-full-access")
}

/// Hidden folders in the home folder that hold Agent instructions and plans, not secrets: file refs into them
/// need no approval (`editor::sensitive`).
pub fn agent_home_folders() -> &'static [&'static str] {
    &[".claude", ".agents"]
}

/// How Agents prefix the title of a Harness MCP tool call: Claude `mcp__harness__git_status`,
/// Codex `mcp.harness.git_status`. Titles are the Agent's own text, so they only name a tool; they
/// never vouch for it (`mcp::trusted_harness_call`).
pub fn harness_tool_prefixes() -> &'static [&'static str] {
    &["mcp__harness__", "mcp.harness."]
}

/// A tool call's `command` given as an argv array, as one command line. Codex wraps commands as
/// `["bash", "-lc", "<script>"]`; the script is what the Permission Policy must see.
pub fn command_from_parts(parts: &[&str]) -> String {
    match parts {
        [_, flag, script] if flag.starts_with('-') && flag.ends_with('c') => (*script).to_owned(),
        _ => parts.join(" "),
    }
}

/// The plan an Agent asks to have approved: Markdown. ACP has no field for it.
pub fn plan(kind: Option<&str>, raw_input: Option<&Value>) -> Option<String> {
    claude::plan(kind, raw_input)
}

/// What a plan approval option does besides approving: the Agent mode it switches to and whether
/// it clears the context. ACP has no field for either.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct PlanOptionFacts {
    pub mode: Option<String>,
    pub clears_context: bool,
}

/// Read from the option name (Claude). Codex options (`implement_plan` / `revise_plan`) match nothing: no mode, no clear.
pub fn plan_option_facts(name: &str) -> PlanOptionFacts {
    let n = name.to_lowercase();
    let mode = if n.starts_with("no,") {
        None
    } else if n.contains("auto mode") {
        Some("auto")
    } else if n.contains("bypass permissions") {
        Some("bypassPermissions")
    } else if n.contains("accept edits") {
        Some("acceptEdits")
    } else if n.contains("manually approve edits") {
        Some("default")
    } else {
        None
    };
    PlanOptionFacts { mode: mode.map(str::to_owned), clears_context: mode.is_some() && n.contains("clear context") }
}

/// What a tool call that starts a subagent asked it to do. ACP has no notion of subagents.
pub fn subagent_info(raw_input: Option<&Value>) -> Option<crate::api::SubagentInfo> {
    claude::subagent_info(raw_input)
}

/// The facts a View needs to show a tool call, out of the call as the Agent sent it (`kind`,
/// `title`, `locations`, `rawInput`, `rawOutput`, `content`, merged over its updates). ACP carries
/// some of them (kind, locations); the rest are Agents' own conventions.
///
/// Why: ACP has no field for a command, a loaded tool or an MCP server, and Views must not parse
/// titles. Whose: Claude's titles and tool output (`Write <path>`, `Read <path>`, `mcp__s__t`,
/// `Terminal` while a command streams, `ToolSearch` output, `N<tab>` line numbers), and Codex's argv
/// `command` (a shell wrapper). They are applied to every Agent: another Agent's tool that happens
/// to look the same gets the same facts, and one that does not gets none, so a View falls back to
/// the plain title. Remove a convention once ACP carries the fact. The same cases run in
/// `@harness/api` (`toolDetail`, the fallback for logs recorded before this) from
/// `tests/cases/tool_detail.json`, so the two cannot drift.
pub fn tool_detail(call: &Value) -> ToolDetail {
    claude::tool_detail(call)
}

/// Claude Agent (claude-agent-acp).
mod claude {
    use super::*;

    /// The sign-in in Claude Code's global config: `<CLAUDE_CONFIG_DIR or home>/.claude.json`, or a
    /// legacy `<config folder>/.config.json` when that one is a non-empty file (the CLI prefers it).
    /// OAuth sign-ins store `oauthAccount.emailAddress` and `organizationName` there (the token
    /// itself is in the Keychain); an API key sign-in stores `primaryApiKey`, never read out.
    pub fn identity(config_dir: Option<&std::path::Path>, user_home: &std::path::Path) -> Option<crate::api::AccountIdentity> {
        let folder = config_dir.map(std::path::Path::to_path_buf).unwrap_or_else(|| user_home.join(".claude"));
        let legacy = folder.join(".config.json");
        let file =
            if std::fs::metadata(&legacy).is_ok_and(|m| m.is_file() && m.len() > 0) { legacy } else { config_dir.unwrap_or(user_home).join(".claude.json") };
        // The file also holds per-project history, so it can be large.
        let cfg = read_json(&file, 16 << 20)?;
        let acc = cfg.get("oauthAccount");
        let email = acc.and_then(|a| a.get("emailAddress")).and_then(name_text);
        // A personal account's organization is "<email>'s Organization": no news next to the email.
        let org =
            acc.and_then(|a| a.get("organizationName")).and_then(name_text).filter(|o| email.as_ref().is_none_or(|e| *o != format!("{e}'s Organization")));
        let api_key = cfg.get("primaryApiKey").and_then(Value::as_str).is_some_and(|k| !k.is_empty());
        let method = (email.is_none() && api_key).then(|| "API key".to_owned());
        Some(crate::api::AccountIdentity { email, org, method })
    }

    /// Plan Mode: the exit-plan tool is a `switch_mode` call with the plan in `rawInput.plan`.
    pub fn plan(kind: Option<&str>, raw_input: Option<&Value>) -> Option<String> {
        let plan = raw_input?.get("plan")?.as_str()?;
        (kind == Some("switch_mode") && !plan.is_empty()).then(|| plan.to_owned())
    }

    /// The Task tool: `rawInput` is `{ description, prompt, subagent_type, model? }`.
    pub fn subagent_info(raw_input: Option<&Value>) -> Option<crate::api::SubagentInfo> {
        let i = raw_input?;
        let prompt = i.get("prompt")?.as_str()?;
        let str_of = |k: &str| i.get(k).and_then(Value::as_str).filter(|v| !v.is_empty()).map(str::to_owned);
        (i.get("subagent_type").is_some() || i.get("description").is_some()).then(|| crate::api::SubagentInfo {
            prompt: prompt.to_owned(),
            agent_type: str_of("subagent_type"),
            model: str_of("model"),
        })
    }

    const BARE_TITLES: &[&str] = &["Terminal", "Read File", "Fetch", "Edit", "Web search"];

    /// Facts read from Claude's tool conventions: titles (`Write <path>`, `Read <path>`,
    /// `mcp__<server>__<tool>`, `Terminal` while the command streams), the `ToolSearch` output,
    /// and `N<tab>` line numbers on Read output.
    pub fn tool_detail(call: &Value) -> ToolDetail {
        let kind = call.get("kind").and_then(Value::as_str);
        let title = call.get("title").and_then(Value::as_str).unwrap_or("");
        let raw_input = call.get("rawInput");
        let mut d = ToolDetail::default();
        if kind == Some("execute") {
            d.command = command(raw_input, title);
        }
        if kind == Some("read") {
            let path = call
                .pointer("/locations/0/path")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .or_else(|| title.strip_prefix("Read ").filter(|p| !BARE_TITLES.contains(&title) && !p.is_empty() && !p.contains('\n')).map(str::to_owned));
            d.read = Some(ReadDetail { path, line_numbered: call.get("content").is_some_and(line_numbered) });
        }
        d.mcp = mcp_of(title);
        if title == "ToolSearch" {
            d.loaded_tools = Some(loaded_tools(call));
            d.search_query =
                raw_input.and_then(|i| i.get("query")).and_then(Value::as_str).filter(|q| !q.is_empty() && !q.starts_with("select:")).map(str::to_owned);
        }
        let blank = BARE_TITLES.contains(&title);
        let (op, target) = if let Some(path) = title.strip_prefix("Write ") {
            (Some(ToolOp::Write), path.to_owned())
        } else if let Some(query) = title.strip_prefix("Search ").filter(|q| q.starts_with('"')) {
            (Some(ToolOp::WebSearch), query.to_owned())
        } else if blank {
            (None, String::new())
        } else {
            (None, strip_verb(title).to_owned())
        };
        d.op = op;
        d.target = (target != title).then_some(target);
        d
    }

    /// `Read file `, `Read `, `Edit ` or `Fetch ` at the start of a title.
    fn strip_verb(title: &str) -> &str {
        ["Read file ", "Read ", "Edit ", "Fetch "].iter().find_map(|p| title.strip_prefix(p)).unwrap_or(title)
    }

    /// `rawInput.command` (a string, or argv), else the title unless it only says `Terminal`.
    fn command(raw_input: Option<&Value>, title: &str) -> Option<String> {
        match raw_input.and_then(|i| i.get("command")) {
            Some(Value::String(s)) if !s.trim().is_empty() => return Some(s.clone()),
            Some(Value::Array(parts)) => {
                let parts: Option<Vec<&str>> = parts.iter().map(Value::as_str).collect();
                if let Some(parts) = parts {
                    return Some(shown_command(&parts)).filter(|c| !c.is_empty());
                }
            }
            _ => {}
        }
        (!title.is_empty() && title != "Terminal").then(|| title.to_owned())
    }

    /// An argv as the command line to show: only a shell's `-c` wrapper (`bash -lc "<script>"`) shows
    /// its script; any other argv is joined (`grep -ic foo` is not a wrapper).
    fn shown_command(parts: &[&str]) -> String {
        const SHELLS: &[&str] = &["sh", "bash", "zsh", "dash", "fish", "ksh"];
        match parts {
            [shell, flag, script] if SHELLS.contains(&shell.rsplit('/').next().unwrap_or(shell)) && flag.starts_with('-') && flag.ends_with('c') => {
                (*script).to_owned()
            }
            _ => parts.join(" "),
        }
    }

    /// `mcp__<server>__<tool>`; the server is the shortest name followed by `__` and a tool.
    fn mcp_of(name: &str) -> Option<McpTool> {
        let rest = name.strip_prefix("mcp__")?;
        if rest.contains(['\n', '\r', '\u{2028}', '\u{2029}']) {
            return None;
        }
        let at = (1..rest.len()).find(|&i| rest.is_char_boundary(i) && rest[i..].starts_with("__") && rest.len() > i + 2)?;
        Some(McpTool { server: rest[..at].to_owned(), tool: rest[at + 2..].to_owned() })
    }

    /// A `ToolSearch` call's loaded tools: `tool_reference` items in its output, else `Tool: <name>` text blocks.
    fn loaded_tools(call: &Value) -> Vec<ToolRef> {
        let name_ref = |n: &str| ToolRef { name: n.to_owned(), mcp: mcp_of(n) };
        let refs: Vec<ToolRef> = call
            .get("rawOutput")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter(|r| r.get("type").and_then(Value::as_str) == Some("tool_reference"))
            .filter_map(|r| r.get("tool_name").and_then(Value::as_str))
            .map(name_ref)
            .collect();
        if !refs.is_empty() {
            return refs;
        }
        content_texts(call.get("content"))
            .filter_map(|t| t.trim().strip_prefix("Tool: ").filter(|n| !n.is_empty() && !n.contains(char::is_whitespace)).map(name_ref))
            .collect()
    }

    /// The text of each `{ type: "content", content: { type: "text", text } }` block.
    fn content_texts(content: Option<&Value>) -> impl Iterator<Item = &str> {
        content
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|b| (b.get("type").and_then(Value::as_str) == Some("content")).then(|| b.pointer("/content/text").and_then(Value::as_str)).flatten())
    }

    /// Some text block is one code fence whose lines are all `N<tab>code`, counting up by one.
    fn line_numbered(content: &Value) -> bool {
        content_texts(Some(content)).any(|t| fence_code(t).is_some_and(|code| numbers(code).is_some()))
    }

    /// The code of a text that is one fenced block (a closing fence inside means several).
    fn fence_code(text: &str) -> Option<&str> {
        let t = text.trim();
        let ticks = t.len() - t.trim_start_matches('`').len();
        if ticks < 3 {
            return None;
        }
        let (fence, rest) = t.split_at(ticks);
        let (lang, body) = rest.split_once('\n')?;
        if !lang.chars().all(|c| c.is_ascii_alphanumeric() || "_+#.-".contains(c)) {
            return None;
        }
        let body = body.strip_suffix(fence)?;
        let code = body.strip_suffix('\n').unwrap_or(body);
        (!code.lines().any(|l| l.trim_end() == fence)).then_some(code)
    }

    /// The first line number of `N<tab>`-prefixed lines that count up by one.
    fn numbers(code: &str) -> Option<u64> {
        let mut first = None;
        for (i, line) in code.split('\n').enumerate() {
            let (n, _) = line.trim_start().split_once('\t')?;
            let n: u64 = n.parse().ok().filter(|_| n.bytes().all(|b| b.is_ascii_digit()))?;
            if n != *first.get_or_insert(n) + i as u64 {
                return None;
            }
        }
        first
    }

    /// When the Harness itself runs under another agent app (e.g. launched from a Claude desktop
    /// terminal), `CLAUDE*` vars make a spawned Claude Code use the host's auth and IPC instead of
    /// the user's own login.
    pub fn stripped_env() -> Vec<String> {
        const KEEP: &[&str] = &["CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CONFIG_DIR"];
        std::env::vars_os()
            .filter_map(|(k, _)| k.into_string().ok())
            .filter(|k| (k.starts_with("CLAUDE") && !KEEP.contains(&k.as_str())) || k == "ANTHROPIC_BASE_URL")
            .collect()
    }

    /// Recent Claude models omit thinking text by default, so `agent_thought_chunk` updates are
    /// empty and no thinking shows. ACP has no standard way to ask for thinking text.
    ///
    /// Through the SDK, recent Claude models get no todo tools (`TodoWrite`, `TaskCreate`, ...)
    /// unless `CLAUDE_CODE_ENABLE_TODO_TOOLS` is set, so they never send an ACP `plan` and the
    /// task list stays empty.
    pub fn extra_env() -> Vec<(&'static str, &'static str)> {
        vec![("CLAUDE_CODE_THINKING_DISPLAY", "summarized"), ("CLAUDE_CODE_ENABLE_TODO_TOOLS", "1")]
    }

    /// Subagents. ACP has no notion of them; without this, a subagent's tool calls look like the
    /// main Agent's and it is unclear how far each subagent is.
    /// - `_meta.claudeCode.parentToolUseId`: the Task call that started the subagent. It is on
    ///   message and thought chunks too; without it the subagent's text joins the main Agent's.
    /// - A Task call for a background subagent completes at once ("Async agent launched").
    /// - The background subagent's `SubagentHandback` call carries its final report.
    ///
    /// Background shell commands: a Bash call that runs in the background (or was moved there on
    /// timeout) completes at once, and the Agent sends no signal when the job ends. Without this,
    /// the Session looks idle while the job works.
    pub fn adjust(u: &Value, kind: &mut EventKind) {
        let parent = u.pointer("/_meta/claudeCode/parentToolUseId").and_then(Value::as_str).map(str::to_owned);
        match kind {
            EventKind::ToolCall { title, raw_input, parent_tool_call_id, report, .. } => {
                if title == "SubagentHandback" && parent.is_some() {
                    *report = raw_input.as_ref().and_then(|i| i["message"].as_str()).map(str::to_owned);
                }
                *parent_tool_call_id = parent;
            }
            EventKind::ToolCallUpdate { content, parent_tool_call_id, background, background_job, .. } => {
                let texts =
                    || content.as_ref().and_then(Value::as_array).into_iter().flatten().filter_map(|b| b.pointer("/content/text").and_then(Value::as_str));
                *background = texts().any(|t| t.starts_with("Async agent launched"));
                *background_job = texts().find_map(background_job_of);
                *parent_tool_call_id = parent;
            }
            EventKind::AgentMessageChunk { parent_tool_call_id, .. } | EventKind::AgentThoughtChunk { parent_tool_call_id, .. } => {
                *parent_tool_call_id = parent;
            }
            _ => {}
        }
    }

    /// Reads "Command running in background with ID: <id>. Output is being written to: <file>.output"
    /// or "... was moved to the background (ID: <id>). Output is being written to: ...".
    fn background_job_of(text: &str) -> Option<BackgroundJob> {
        let after = |marker: &str| text.find(marker).map(|i| &text[i + marker.len()..]);
        let rest = after("Command running in background with ID: ").or_else(|| after("moved to the background (ID: "))?;
        let id: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').collect();
        let file = after("Output is being written to: ")?;
        let end = file.find(".output")? + ".output".len();
        let output_file = file[..end].trim().to_owned();
        (!id.is_empty() && output_file.starts_with('/')).then_some(BackgroundJob { id, output_file })
    }
}

/// Codex Agent (codex-acp).
mod codex {
    use serde_json::Value;

    /// Codex has its `update_plan` tool (the task list, sent as ACP `plan`) only when
    /// `tools.update_plan.enabled` is set; codex-acp passes `CODEX_CONFIG` (JSON) into each thread's
    /// config. ACP has no standard way to ask for a task list.
    pub fn extra_env() -> Vec<(&'static str, &'static str)> {
        vec![("CODEX_CONFIG", r#"{"tools.update_plan.enabled":true}"#)]
    }

    /// The sign-in in `<CODEX_HOME>/auth.json`. A ChatGPT sign-in has `tokens.id_token`, a JWT whose
    /// payload (read, not verified: it is only a hint) has `email` and, under
    /// `https://api.openai.com/auth`, the `organizations` (`title`, `is_default`). An API key
    /// sign-in has `auth_mode: "apikey"` or `OPENAI_API_KEY` and no tokens. No token or key is
    /// returned. With the Keychain store (`cli_auth_credentials_store`) there is no file: `None`.
    pub fn identity(home: &std::path::Path) -> Option<crate::api::AccountIdentity> {
        let auth = super::read_json(&home.join("auth.json"), 1 << 20)?;
        if let Some(claims) = auth.pointer("/tokens/id_token").and_then(Value::as_str).and_then(jwt_payload) {
            let orgs = claims.get("https://api.openai.com/auth").and_then(|a| a.get("organizations")).and_then(Value::as_array);
            let org = orgs
                .and_then(|o| o.iter().find(|x| x.get("is_default").and_then(Value::as_bool) == Some(true)).or_else(|| o.first()))
                .and_then(|o| o.get("title"))
                .and_then(super::name_text);
            return Some(crate::api::AccountIdentity { email: claims.get("email").and_then(super::name_text), org, method: Some("ChatGPT".into()) });
        }
        let mode = auth.get("auth_mode").and_then(Value::as_str).is_some_and(|m| m.eq_ignore_ascii_case("apikey"));
        let key = auth.get("OPENAI_API_KEY").and_then(Value::as_str).is_some_and(|k| !k.is_empty());
        (mode || key).then(|| crate::api::AccountIdentity { method: Some("API key".into()), ..Default::default() })
    }

    /// The payload of a JWT, decoded but not verified.
    fn jwt_payload(token: &str) -> Option<Value> {
        use base64::Engine;
        let part = token.split('.').nth(1)?;
        let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(part.trim_end_matches('=')).ok()?;
        serde_json::from_slice(&bytes).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn call(title: &str, raw_input: Value) -> EventKind {
        EventKind::ToolCall {
            tool_call_id: "c".into(),
            title: title.into(),
            kind: None,
            status: None,
            content: json!([]),
            locations: json!([]),
            raw_input: Some(raw_input),
            parent_tool_call_id: None,
            report: None,
            harness_tool: None,
            plan: None,
            subagent: None,
            commit_message: None,
            detail: None,
        }
    }

    #[test]
    fn claude_subagent_parent_and_report() {
        let u = json!({ "_meta": { "claudeCode": { "parentToolUseId": "task1" } } });
        let mut k = call("SubagentHandback", json!({ "message": "No." }));
        adjust(&u, &mut k);
        assert!(matches!(&k, EventKind::ToolCall { parent_tool_call_id: Some(p), report: Some(r), .. } if p == "task1" && r == "No."));

        // Without a parent it is not a subagent's report.
        let mut k = call("SubagentHandback", json!({ "message": "No." }));
        adjust(&json!({}), &mut k);
        assert!(matches!(&k, EventKind::ToolCall { parent_tool_call_id: None, report: None, .. }));
    }

    #[test]
    fn claude_subagent_chunks_get_parent() {
        let u = json!({ "_meta": { "claudeCode": { "parentToolUseId": "task1" } } });
        let mut t = EventKind::AgentThoughtChunk { text: "hm".into(), parent_tool_call_id: None };
        adjust(&u, &mut t);
        assert!(matches!(&t, EventKind::AgentThoughtChunk { parent_tool_call_id: Some(p), .. } if p == "task1"));
        let mut m = EventKind::AgentMessageChunk { text: "hi".into(), parent_tool_call_id: None };
        adjust(&u, &mut m);
        assert!(matches!(&m, EventKind::AgentMessageChunk { parent_tool_call_id: Some(p), .. } if p == "task1"));

        // The main Agent's chunks have no `_meta`.
        let mut m = EventKind::AgentMessageChunk { text: "hi".into(), parent_tool_call_id: None };
        adjust(&json!({}), &mut m);
        assert!(matches!(&m, EventKind::AgentMessageChunk { parent_tool_call_id: None, .. }));
    }

    #[test]
    fn auto_modes() {
        for m in ["auto", "bypassPermissions", "agent", "agent-full-access"] {
            assert!(auto_mode(m), "{m}");
        }
        for m in ["default", "acceptEdits", "plan", "read-only", "workspace-write", ""] {
            assert!(!auto_mode(m), "{m}");
        }
    }

    #[test]
    fn claude_plan_and_subagent_prompt() {
        let plan = json!({ "plan": "# Plan\n- a" });
        assert_eq!(plan_of(Some("switch_mode"), &plan).as_deref(), Some("# Plan\n- a"));
        assert_eq!(plan_of(Some("execute"), &plan), None);
        assert_eq!(plan_of(Some("switch_mode"), &json!({})), None);

        let task = json!({ "description": "Find it", "prompt": "Look for X", "subagent_type": "Explore" });
        let info = subagent_info(Some(&task)).unwrap();
        assert_eq!((info.prompt.as_str(), info.agent_type.as_deref(), info.model), ("Look for X", Some("Explore"), None));
        let task = json!({ "description": "Find it", "prompt": "P", "subagent_type": "Plan", "model": "opus" });
        assert_eq!(subagent_info(Some(&task)).unwrap().model.as_deref(), Some("opus"));
        // A bare `prompt` is not a subagent task.
        assert_eq!(subagent_info(Some(&json!({ "prompt": "hi" }))), None);
        assert_eq!(subagent_info(None), None);
    }

    fn plan_of(kind: Option<&str>, i: &Value) -> Option<String> {
        plan(kind, Some(i))
    }

    #[test]
    fn option_catalog_parses_with_unique_ids_and_env_names() {
        let raw: std::collections::BTreeMap<String, Vec<Value>> = serde_json::from_str(include_str!("../agent-options.json")).unwrap();
        assert!(raw.contains_key("claude-acp"));
        for (agent, entries) in raw {
            let defs = catalog(&agent);
            assert_eq!(defs.len(), entries.len(), "every entry of {agent} parses");
            let ids: std::collections::BTreeSet<_> = defs.iter().map(|d| d.id.as_str()).collect();
            let targets: std::collections::BTreeSet<_> = defs.iter().map(|d| (d.env.as_str(), d.key.as_deref())).collect();
            assert_eq!((ids.len(), targets.len()), (defs.len(), defs.len()), "{agent}: ids and env names (with keys) are unique");
            for d in &defs {
                assert!(crate::agent_prefs::valid_env_name(&d.env) && d.env != "PATH", "{}", d.env);
                // An env var holds either one value or a JSON object of keys, never both.
                assert!(defs.iter().filter(|o| o.env == d.env).all(|o| o.key.is_some() == d.key.is_some()), "{}", d.env);
                match &d.kind {
                    crate::api::AgentOptionKind::Select { options } => assert!(!options.is_empty() && options.iter().all(|c| !c.value.is_empty()), "{}", d.id),
                    crate::api::AgentOptionKind::Number { min: Some(a), max: Some(b), .. } => assert!(a <= b, "{}", d.id),
                    _ => {}
                }
            }
        }
        assert!(catalog("custom-x").is_empty());
    }

    #[test]
    fn claude_thinking_display() {
        assert!(extra_env().contains(&("CLAUDE_CODE_THINKING_DISPLAY", "summarized")));
    }

    #[test]
    fn task_list_tools_enabled() {
        let env = extra_env();
        assert!(env.contains(&("CLAUDE_CODE_ENABLE_TODO_TOOLS", "1")));
        let (_, codex) = env.iter().find(|(k, _)| *k == "CODEX_CONFIG").unwrap();
        let v: Value = serde_json::from_str(codex).unwrap();
        assert_eq!(v["tools.update_plan.enabled"], true);
    }

    #[test]
    fn claude_background_launch() {
        let mut k = EventKind::ToolCallUpdate {
            tool_call_id: "task1".into(),
            title: None,
            kind: None,
            status: Some("completed".into()),
            content: Some(json!([{ "type": "content", "content": { "type": "text", "text": "Async agent launched successfully." } }])),
            locations: None,
            raw_input: None,
            raw_output: None,
            parent_tool_call_id: None,
            background: false,
            background_job: None,
            harness_tool: None,
            plan: None,
            subagent: None,
            commit_message: None,
            detail: None,
            harness_result: None,
        };
        adjust(&json!({}), &mut k);
        assert!(matches!(k, EventKind::ToolCallUpdate { background: true, .. }));
    }

    fn update_with_text(text: &str) -> EventKind {
        EventKind::ToolCallUpdate {
            tool_call_id: "bash1".into(),
            title: None,
            kind: None,
            status: Some("completed".into()),
            content: Some(json!([{ "type": "content", "content": { "type": "text", "text": text } }])),
            locations: None,
            raw_input: None,
            raw_output: None,
            parent_tool_call_id: None,
            background: false,
            background_job: None,
            harness_tool: None,
            plan: None,
            subagent: None,
            commit_message: None,
            detail: None,
            harness_result: None,
        }
    }

    #[test]
    fn claude_background_shell_job() {
        let job = |text: &str| {
            let mut k = update_with_text(text);
            adjust(&json!({}), &mut k);
            match k {
                EventKind::ToolCallUpdate { background_job, background, .. } => {
                    assert!(!background);
                    background_job
                }
                _ => unreachable!(),
            }
        };
        let want = |id: &str, f: &str| Some(BackgroundJob { id: id.into(), output_file: f.into() });

        let started = "```console\nCommand running in background with ID: b771yrkd7. Output is being written to: /private/tmp/claude-501/-Users-x/abc/tasks/b771yrkd7.output. You will be notified when it completes.\n```";
        assert_eq!(job(started), want("b771yrkd7", "/private/tmp/claude-501/-Users-x/abc/tasks/b771yrkd7.output"));

        let moved = "Command did not complete within its 600s timeout and was moved to the background (ID: btk0ee6s2). Output is being written to: /private/tmp/x/tasks/btk0ee6s2.output. Check on it later.";
        assert_eq!(job(moved), want("btk0ee6s2", "/private/tmp/x/tasks/btk0ee6s2.output"));

        assert_eq!(job("total 0\ndrwxr-xr-x  2 me  staff  64 a"), None);
        assert_eq!(job("Command running in background with ID: x1."), None);
    }

    #[test]
    fn plan_option_facts_by_name() {
        let f = |n: &str, _id: &str| plan_option_facts(n);
        let want = |m: Option<&str>, c: bool| PlanOptionFacts { mode: m.map(str::to_owned), clears_context: c };
        assert_eq!(f("Yes, clear context and use auto mode", "a"), want(Some("auto"), true));
        assert_eq!(f("Yes, clear context and bypass permissions", "a"), want(Some("bypassPermissions"), true));
        assert_eq!(f("Yes, clear context and auto-accept edits", "a"), want(Some("acceptEdits"), true));
        assert_eq!(f("Yes, and use auto mode", "a"), want(Some("auto"), false));
        assert_eq!(f("Yes, and bypass permissions", "a"), want(Some("bypassPermissions"), false));
        assert_eq!(f("Yes, manually approve edits", "a"), want(Some("default"), false));
        assert_eq!(f("No, keep planning", "a"), want(None, false));
        assert_eq!(f("Implement plan", "implement_plan"), want(None, false));
        assert_eq!(f("Revise plan", "revise_plan"), want(None, false));
        assert_eq!(f("whatever", "x"), PlanOptionFacts::default());
    }

    fn ident(email: Option<&str>, org: Option<&str>, method: Option<&str>) -> Option<crate::api::AccountIdentity> {
        Some(crate::api::AccountIdentity { email: email.map(Into::into), org: org.map(Into::into), method: method.map(Into::into) })
    }

    fn jwt(claims: &Value) -> String {
        use base64::Engine;
        let b = |v: &Value| base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(v.to_string());
        format!("{}.{}.sig-not-checked", b(&json!({"alg": "RS256"})), b(claims))
    }

    #[test]
    fn claude_identity_reads_the_global_config_where_the_cli_does() {
        let home = tempfile::tempdir().unwrap();
        let folder = tempfile::tempdir().unwrap();
        let cfg = |email: &str, org: &str| {
            json!({"oauthAccount": {"emailAddress": email, "organizationName": org, "accountUuid": "u-1"}, "projects": {}}).to_string()
        };
        // Inherit (no CLAUDE_CONFIG_DIR): `$HOME/.claude.json`.
        std::fs::write(home.path().join(".claude.json"), cfg("home@example.com", "Acme")).unwrap();
        assert_eq!(account_identity("claude-acp", None, home.path()), ident(Some("home@example.com"), Some("Acme"), None));
        // A folder account: `<CLAUDE_CONFIG_DIR>/.claude.json`, not the one in home.
        assert_eq!(account_identity("claude-acp", Some(folder.path()), home.path()), None);
        std::fs::write(folder.path().join(".claude.json"), cfg("work@example.com", "work@example.com's Organization")).unwrap();
        assert_eq!(account_identity("claude-acp", Some(folder.path()), home.path()), ident(Some("work@example.com"), None, None));
        // A legacy `.config.json` in the config folder wins, as in the CLI.
        std::fs::write(folder.path().join(".config.json"), cfg("old@example.com", "Old Co")).unwrap();
        assert_eq!(account_identity("claude-acp", Some(folder.path()), home.path()), ident(Some("old@example.com"), Some("Old Co"), None));
    }

    #[test]
    fn claude_identity_api_key_and_bad_files() {
        let dir = tempfile::tempdir().unwrap();
        let at = |body: &str| {
            std::fs::write(dir.path().join(".claude.json"), body).unwrap();
            account_identity("claude-acp", Some(dir.path()), dir.path())
        };
        let id = at(r#"{"primaryApiKey": "sk-ant-made-up-key"}"#);
        assert_eq!(id, ident(None, None, Some("API key")));
        assert!(!format!("{id:?}").contains("sk-ant"));
        assert_eq!(at("{not json"), None);
        assert_eq!(at(r#"{"oauthAccount": {"emailAddress": 42}}"#), None);
        assert_eq!(at(r#"{"oauthAccount": {"emailAddress": "  "}}"#), None);
        assert_eq!(at("[]"), None);
        assert_eq!(account_identity("custom-agent", Some(dir.path()), dir.path()), None);
    }

    #[test]
    fn codex_identity_decodes_the_id_token_and_never_returns_tokens() {
        let home = tempfile::tempdir().unwrap();
        let codex_home = tempfile::tempdir().unwrap();
        let claims = json!({
            "email": "dev@example.com",
            "https://api.openai.com/auth": {"chatgpt_plan_type": "team", "organizations": [
                {"id": "org-1", "title": "Personal", "is_default": false},
                {"id": "org-2", "title": "Example Labs", "is_default": true},
            ]},
        });
        let auth = json!({"auth_mode": "chatgpt", "OPENAI_API_KEY": null, "tokens": {
            "id_token": jwt(&claims), "access_token": "made-up-access", "refresh_token": "made-up-refresh", "account_id": "acc-1",
        }});
        std::fs::write(codex_home.path().join("auth.json"), auth.to_string()).unwrap();
        let id = account_identity("codex-acp", Some(codex_home.path()), home.path());
        assert_eq!(id, ident(Some("dev@example.com"), Some("Example Labs"), Some("ChatGPT")));
        assert!(!format!("{id:?}").contains("made-up"));
        // Inherit: `~/.codex/auth.json`; none there.
        assert_eq!(account_identity("codex-acp", None, home.path()), None);
        std::fs::create_dir(home.path().join(".codex")).unwrap();
        let api = json!({"auth_mode": "apikey", "OPENAI_API_KEY": "sk-made-up"});
        std::fs::write(home.path().join(".codex/auth.json"), api.to_string()).unwrap();
        let id = account_identity("codex-acp", None, home.path());
        assert_eq!(id, ident(None, None, Some("API key")));
        assert!(!format!("{id:?}").contains("sk-made-up"));
    }

    #[test]
    fn codex_identity_bad_files_are_none() {
        let dir = tempfile::tempdir().unwrap();
        let at = |body: &str| {
            std::fs::write(dir.path().join("auth.json"), body).unwrap();
            account_identity("codex-acp", Some(dir.path()), dir.path())
        };
        assert_eq!(at("nope"), None);
        assert_eq!(at(r#"{"tokens": {"id_token": "not-a-jwt"}}"#), None);
        assert_eq!(at(r#"{"tokens": {"id_token": "a.%%%.c"}}"#), None);
        assert_eq!(at(r#"{"auth_mode": "chatgpt", "OPENAI_API_KEY": null}"#), None);
        // Over the size cap.
        std::fs::write(dir.path().join("auth.json"), format!(r#"{{"OPENAI_API_KEY": "{}"}}"#, "x".repeat(2 << 20))).unwrap();
        assert_eq!(account_identity("codex-acp", Some(dir.path()), dir.path()), None);
    }
}
