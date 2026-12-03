//! Deterministic ACP agent for Harness tests. Behaviour is driven by the user's own prompt text:
//! the last text block of the prompt (`command`). Earlier blocks (a Context Seed, quoted excerpts)
//! never trigger anything, except that a `<context>` block anywhere makes the answer "seeded".
//!
//! Every Turn answers "Working on it.", sets a Task List, and ends `end_turn` with " Done.", unless
//! a trigger below returns early. Triggers:
//! - contains "tool": a tool call (`echo hi`) that completes
//! - contains "permission": the same tool call first asks for permission; rejection fails it
//! - contains "write": appends a line to `fake.txt` in the Session's cwd
//! - contains "title": sets the Session title "Fake title"
//! - contains "slow": waits 1.5 s before answering
//! - starts with "gated <file>": waits until `<file>` exists (at most 60 s) before answering
//! - contains "crash": the process exits mid-Turn
//! - contains "hangup": stdout closes mid-Turn but the process lingers (like a killed child of npx)
//! - starts with "env <A,B,..>": answers "env: A=<value or unset> B=..." from its own env
//! - contains "echo-prompt": answers "prompt: <the whole prompt text, blocks joined by ' '>"
//! - contains "show-context": a `<harness_context>` block is not part of the prompt text; answers
//!   "context: <the block>" (or "context: none")
//! - starts with "history": answers "history: <earlier prompts of this Agent Session, joined by
//!   ' | '>" (a fork starts with a copy of its source's) and ends the Turn
//! - starts with "mcp-servers": answers "servers: <name:kind of each MCP server it was given>"
//! - starts with "mcp-list": answers "tools: <the tool names of the `harness` MCP server>"
//! - starts with "mcp <tool> <json>": calls `<tool>` on the `harness` MCP server and answers
//!   "mcp: <result text>" (or "mcp error: ...")
//! - starts with "spoof <kind> <title>": a tool call of that kind (`execute` carries a `command`,
//!   `read-outside` a read of `/etc/hosts`, `switch_mode` a plan approval) with that title, asking
//!   for permission under that title; answers "spoof: allowed" or "spoof: rejected"
//! - starts with "background-job <file>": a tool call that completes at once with the text Claude's
//!   Bash tool uses for a job left running, writing to `<file>` (see `agent_quirks::background_job_of`)
//! - starts with "fault-malformed": a line of malformed JSON on stdout mid-Turn, then the Turn
//!   carries on
//! - starts with "fault-hang": never answers the prompt (and ignores `session/cancel`)
//! - starts with "fault-big": a `tool_call_update` with a 10 MB `rawOutput`, then the Turn ends
//! - starts with "fault-late-permission": waits for `session/cancel`, then asks for permission and
//!   answers the prompt `cancelled` once the request is answered
//! - a prompt carrying a `<context>` block (Context Seed) first answers "seeded"
//! - a prompt with non-text blocks first answers "blocks: <kinds>" (e.g. `text,image,resource_link`)
//!
//! `session/set_config_option` answers with the new options (a `model` select `a`/`b` and a `mode`
//! select `default`/`auto`).
//!
//! Flags: `--resume` / `--load` advertise those capabilities for any `fake-*` session id; load
//! replays one message chunk ("replayed") before answering. `--resume-fails=N` fails the first N
//! resumes of this process; `--resume-delay-ms=N` makes each resume take N ms. `--no-http-mcp`
//! makes the Harness use the stdio shim. `--auth` advertises an agent auth method (`login`) and,
//! when the client offers terminal auth, a terminal one (`tui`, args `--login`), and refuses
//! `session/new` with `auth_required` until `authenticate(login)` succeeds. With
//! `--auth-file=<path>` it is signed in from the start when that file exists; `--login` (the
//! terminal method) prints a line, creates that file and exits 0, or exits N without creating it
//! when given `--login-exit=N`; with `--login-env=A,B` the file holds `A=<value or unset> B=...`
//! from the login's env instead of "signed in". `--images` advertises image and embedded-context prompt
//! capabilities. `--fork` advertises `session/fork` (new id, copy of the source's history); with
//! `--fork-fail` the request is refused. `--exit` prints a line to stderr and exits at startup
//! (Agent conformance check tests). `--legacy-modes` makes it an Agent with legacy session modes
//! (`default`, `plan`) and no config options (`session/set_mode` answers; the mode starts `default`);
//! `--pid-file=<path>` writes its pid and the pid of a `sleep` grandchild (one per line) at startup;
//! `--ignore-stdin-eof` keeps the process alive after the Harness hangs up; `--init-delay-ms=N` delays
//! the answer to `initialize`. `--ignore-sigterm` makes the process ignore SIGTERM. `--plan-mode` adds a `plan` value to the mode config option. A prompt containing "usage" sends a
//! `usage_update` (1200 of 200000).

use agent_client_protocol::schema::v1::*;
use agent_client_protocol::{Agent, Client, ConnectionTo, Stdio};

/// `A=<value or unset> B=...` for the comma-separated `names`, from this process's env.
fn env_line(names: &str) -> String {
    names.split(',').map(|n| format!("{n}={}", std::env::var(n).unwrap_or_else(|_| "<unset>".into()))).collect::<Vec<_>>().join(" ")
}

fn update(cx: &ConnectionTo<Client>, session: &SessionId, u: SessionUpdate) -> agent_client_protocol::Result<()> {
    cx.send_notification(SessionNotification::new(session.clone(), u))
}

fn text(t: &str) -> SessionUpdate {
    SessionUpdate::AgentMessageChunk(ContentChunk::new(ContentBlock::Text(TextContent::new(t))))
}

/// How long `session/resume` takes (`--resume-delay-ms=N`).
static RESUME_DELAY_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// How many more resumes must fail (`--resume-fails=N`).
static RESUME_FAILS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

/// cwd per Agent Session.
static CWDS: std::sync::Mutex<Vec<(String, std::path::PathBuf)>> = std::sync::Mutex::new(Vec::new());

fn remember_cwd(id: &SessionId, cwd: &std::path::Path) {
    CWDS.lock().unwrap().push((id.to_string(), cwd.to_owned()));
}

/// MCP servers per Agent Session.
static MCP: std::sync::Mutex<Vec<(String, Vec<McpServer>)>> = std::sync::Mutex::new(Vec::new());

fn remember_mcp(id: &SessionId, servers: &[McpServer]) {
    MCP.lock().unwrap().push((id.to_string(), servers.to_vec()));
}

/// Calls a tool (or lists tools when `tool` is None) on the session's `harness` MCP server.
async fn harness_mcp(id: &SessionId, tool: Option<&str>, args: serde_json::Value) -> Result<String, String> {
    use rmcp::ServiceExt;
    let servers = MCP.lock().unwrap().iter().rev().find(|(s, _)| *s == id.to_string()).map(|(_, m)| m.clone()).unwrap_or_default();
    let server = servers
        .into_iter()
        .find(|s| serde_json::to_value(s).ok().and_then(|v| v["name"].as_str().map(str::to_owned)).as_deref() == Some("harness"))
        .ok_or("no harness MCP server")?;
    let client = match server {
        McpServer::Http(h) => {
            let token = h.headers.iter().find(|x| x.name == "Authorization").map(|x| x.value.trim_start_matches("Bearer ").to_owned()).unwrap_or_default();
            let config = rmcp::transport::streamable_http_client::StreamableHttpClientTransportConfig::with_uri(h.url).auth_header(token);
            ().serve(rmcp::transport::StreamableHttpClientTransport::from_config(config)).await.map_err(|e| e.to_string())?
        }
        McpServer::Stdio(s) => {
            let mut cmd = tokio::process::Command::new(&s.command);
            cmd.args(&s.args).envs(s.env.iter().map(|e| (e.name.clone(), e.value.clone())));
            ().serve(rmcp::transport::TokioChildProcess::new(cmd).map_err(|e| e.to_string())?).await.map_err(|e| e.to_string())?
        }
        _ => return Err("unsupported transport".into()),
    };
    let out = match tool {
        None => {
            let tools = client.list_all_tools().await.map_err(|e| e.to_string())?;
            Ok(tools.iter().map(|t| t.name.to_string()).collect::<Vec<_>>().join(","))
        }
        Some(name) => {
            let mut params = rmcp::model::CallToolRequestParams::new(name.to_owned());
            if let serde_json::Value::Object(m) = args {
                params = params.with_arguments(m);
            }
            let r = client.call_tool(params).await.map_err(|e| e.to_string())?;
            let v = serde_json::to_value(&r).unwrap_or_default();
            let block = |c: &serde_json::Value| match c["text"].as_str() {
                Some(t) => Some(t.to_owned()),
                None => c["data"].as_str().map(|d| format!("image {} {d}", c["mimeType"].as_str().unwrap_or_default())),
            };
            let text = v["content"].as_array().into_iter().flatten().filter_map(block).collect::<Vec<_>>().join("\n");
            if v["isError"].as_bool() == Some(true) { Err(text) } else { Ok(text) }
        }
    };
    let _ = client.cancel().await;
    out
}

/// Agent Sessions that got a `session/cancel`.
static CANCELLED: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

/// Prompts per Agent Session.
static HISTORY: std::sync::Mutex<Vec<(String, Vec<String>)>> = std::sync::Mutex::new(Vec::new());

fn history_of(id: &SessionId) -> Vec<String> {
    HISTORY.lock().unwrap().iter().find(|(s, _)| *s == id.to_string()).map(|(_, h)| h.clone()).unwrap_or_default()
}

fn remember_prompt(id: &SessionId, prompt: &str) {
    let mut all = HISTORY.lock().unwrap();
    match all.iter_mut().find(|(s, _)| *s == id.to_string()) {
        Some((_, h)) => h.push(prompt.to_owned()),
        None => all.push((id.to_string(), vec![prompt.to_owned()])),
    }
}

fn cwd_of(id: &SessionId) -> Option<std::path::PathBuf> {
    CWDS.lock().unwrap().iter().rev().find(|(s, _)| *s == id.to_string()).map(|(_, p)| p.clone())
}

/// `--legacy-modes`: Agent Sessions have session modes instead of config options.
static LEGACY_MODES: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// `--plan-mode`: the mode config option also offers `plan`.
static PLAN_MODE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// The legacy session modes with `current` selected.
fn legacy_modes(current: &str) -> SessionModeState {
    SessionModeState::new(current.to_owned(), vec![SessionMode::new("default", "Manual"), SessionMode::new("plan", "Plan")])
}

/// Config per Agent Session: (model, mode).
static CONFIG: std::sync::Mutex<Vec<(String, (String, String))>> = std::sync::Mutex::new(Vec::new());

fn config_of(id: &SessionId) -> (String, String) {
    let all = CONFIG.lock().unwrap();
    all.iter().rev().find(|(s, _)| *s == id.to_string()).map(|(_, c)| c.clone()).unwrap_or_else(|| ("a".into(), "auto".into()))
}

fn set_config(id: &SessionId, config: (String, String)) -> Vec<SessionConfigOption> {
    let options = config_options(&config);
    CONFIG.lock().unwrap().push((id.to_string(), config));
    options
}

/// A `model` select with values `a` and `b`, and a mode option whose "default" asks before writes and "auto" does not.
fn config_options((model, mode): &(String, String)) -> Vec<SessionConfigOption> {
    vec![
        SessionConfigOption::select("model", "Model", model.clone(), vec![SessionConfigSelectOption::new("a", "A"), SessionConfigSelectOption::new("b", "B")]),
        SessionConfigOption::select("mode", "Mode", mode.clone(), {
            let mut v = vec![SessionConfigSelectOption::new("default", "Manual"), SessionConfigSelectOption::new("auto", "Auto")];
            if PLAN_MODE.load(std::sync::atomic::Ordering::SeqCst) {
                v.push(SessionConfigSelectOption::new("plan", "Plan"));
            }
            v
        })
        .category(SessionConfigOptionCategory::Mode),
    ]
}

/// The `fault-*` scripts: Agent misbehaviour for fault-injection tests.
async fn fault(
    cx: &ConnectionTo<Client>,
    sid: &SessionId,
    command: &str,
    responder: agent_client_protocol::Responder<PromptResponse>,
) -> agent_client_protocol::Result<()> {
    update(cx, sid, text("partial"))?;
    match command {
        "fault-malformed" => {
            {
                use std::io::Write;
                let mut out = std::io::stdout().lock();
                let _ = out.write_all(b"{this is not json\n");
                let _ = out.flush();
            }
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            update(cx, sid, text(" after"))?;
            responder.respond(PromptResponse::new(StopReason::EndTurn))
        }
        "fault-hang" => {
            tokio::time::sleep(std::time::Duration::from_secs(3600)).await;
            responder.respond(PromptResponse::new(StopReason::EndTurn))
        }
        "fault-big" => {
            update(cx, sid, SessionUpdate::ToolCall(ToolCall::new("big-1", "Big output").kind(ToolKind::Execute).status(ToolCallStatus::InProgress)))?;
            let big = serde_json::json!({ "stdout": "x".repeat(10 * 1024 * 1024) });
            update(
                cx,
                sid,
                SessionUpdate::ToolCallUpdate(ToolCallUpdate::new("big-1", ToolCallUpdateFields::new().status(ToolCallStatus::Completed).raw_output(big))),
            )?;
            responder.respond(PromptResponse::new(StopReason::EndTurn))
        }
        "fault-late-permission" => {
            update(cx, sid, SessionUpdate::ToolCall(ToolCall::new("late-1", "Late tool").kind(ToolKind::Execute).status(ToolCallStatus::Pending)))?;
            for _ in 0..500 {
                if CANCELLED.lock().unwrap().contains(&sid.to_string()) {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            let options = vec![
                PermissionOption::new("allow", "Allow", PermissionOptionKind::AllowOnce),
                PermissionOption::new("reject", "Reject", PermissionOptionKind::RejectOnce),
            ];
            let ask = RequestPermissionRequest::new(sid.clone(), ToolCallUpdate::new("late-1", ToolCallUpdateFields::new().title("Late tool")), options);
            let _ = cx.send_request(ask).block_task().await?;
            responder.respond(PromptResponse::new(StopReason::Cancelled))
        }
        _ => responder.respond(PromptResponse::new(StopReason::EndTurn)),
    }
}

#[tokio::main]
async fn main() -> agent_client_protocol::Result<()> {
    let args: Vec<String> = std::env::args().collect();
    let resume = args.iter().any(|a| a == "--resume");
    if let Some(n) = args.iter().find_map(|a| a.strip_prefix("--resume-fails=")) {
        RESUME_FAILS.store(n.parse().unwrap(), std::sync::atomic::Ordering::SeqCst);
    }
    if let Some(n) = args.iter().find_map(|a| a.strip_prefix("--resume-delay-ms=")) {
        RESUME_DELAY_MS.store(n.parse().unwrap_or(0), std::sync::atomic::Ordering::SeqCst);
    }
    let auth_file = args.iter().find_map(|a| a.strip_prefix("--auth-file=")).map(std::path::PathBuf::from);
    if args.iter().any(|a| a == "--login") {
        println!("fake-agent: signing in");
        let code: i32 = args.iter().find_map(|a| a.strip_prefix("--login-exit=")).and_then(|n| n.parse().ok()).unwrap_or(0);
        if code == 0
            && let Some(path) = &auth_file
        {
            let note = args.iter().find_map(|a| a.strip_prefix("--login-env=")).map_or_else(|| "signed in".to_owned(), env_line);
            std::fs::write(path, note).unwrap();
        }
        std::process::exit(code);
    }
    if args.iter().any(|a| a == "--exit") {
        eprintln!("fake-agent: exiting on purpose");
        std::process::exit(3);
    }
    if args.iter().any(|a| a == "--ignore-sigterm") {
        // A registered handler replaces the default action; this one does nothing.
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).unwrap();
        tokio::spawn(async move { while term.recv().await.is_some() {} });
    }
    if let Some(path) = args.iter().find_map(|a| a.strip_prefix("--pid-file=")) {
        #[allow(clippy::zombie_processes, reason = "it is killed with the process group")]
        let grandchild = std::process::Command::new("sleep").arg("3600").stdin(std::process::Stdio::null()).spawn().unwrap();
        let _ = std::fs::write(path, format!("{}\n{}\n", std::process::id(), grandchild.id()));
    }
    let init_delay_ms: u64 = args.iter().find_map(|a| a.strip_prefix("--init-delay-ms=")).and_then(|n| n.parse().ok()).unwrap_or(0);
    let ignore_eof = args.iter().any(|a| a == "--ignore-stdin-eof");
    let load = args.iter().any(|a| a == "--load");
    let auth = args.iter().any(|a| a == "--auth");
    let no_http_mcp = args.iter().any(|a| a == "--no-http-mcp");
    let images = args.iter().any(|a| a == "--images");
    let fork = args.iter().any(|a| a == "--fork");
    let fork_fail = args.iter().any(|a| a == "--fork-fail");
    LEGACY_MODES.store(args.iter().any(|a| a == "--legacy-modes"), std::sync::atomic::Ordering::SeqCst);
    PLAN_MODE.store(args.iter().any(|a| a == "--plan-mode"), std::sync::atomic::Ordering::SeqCst);
    let authed = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(!auth || auth_file.as_ref().is_some_and(|p| p.exists())));
    let authed_new = authed.clone();
    // Ids stay unique across processes so a restarted agent never reuses one.
    let next = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(std::process::id() as u64 * 1000));
    let next_fork = next.clone();
    Agent
        .builder()
        .name("fake-agent")
        .on_receive_request(
            async move |req: InitializeRequest, responder, _cx| {
                if init_delay_ms > 0 {
                    tokio::time::sleep(std::time::Duration::from_millis(init_delay_ms)).await;
                }
                let mut caps = AgentCapabilities::new()
                    .load_session(load)
                    .mcp_capabilities(McpCapabilities::new().http(!no_http_mcp))
                    .prompt_capabilities(PromptCapabilities::new().image(images).embedded_context(images));
                let mut session_caps = SessionCapabilities::new();
                if resume {
                    session_caps = session_caps.resume(SessionResumeCapabilities::new());
                }
                if fork {
                    session_caps = session_caps.fork(SessionForkCapabilities::new());
                }
                if resume || fork {
                    caps = caps.session_capabilities(session_caps);
                }
                let mut resp = InitializeResponse::new(req.protocol_version).agent_capabilities(caps);
                if auth {
                    let mut methods = vec![AuthMethod::Agent(AuthMethodAgent::new("login", "Log in"))];
                    if req.client_capabilities.auth.terminal {
                        methods.push(AuthMethod::Terminal(AuthMethodTerminal::new("tui", "Log in in a terminal").args(vec!["--login".to_owned()])));
                    }
                    resp = resp.auth_methods(methods);
                }
                responder.respond(resp)
            },
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async move |req: AuthenticateRequest, responder, _cx| {
                if req.method_id.to_string() == "login" {
                    authed.store(true, std::sync::atomic::Ordering::SeqCst);
                    responder.respond(AuthenticateResponse::new())
                } else {
                    responder.respond_with_error(Error::invalid_params())
                }
            },
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async move |req: NewSessionRequest, responder, _cx| {
                if !authed_new.load(std::sync::atomic::Ordering::SeqCst) {
                    return responder.respond_with_error(Error::auth_required());
                }
                let n = next.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let id = SessionId::new(format!("fake-{n}"));
                remember_cwd(&id, &req.cwd);
                remember_mcp(&id, &req.mcp_servers);
                if LEGACY_MODES.load(std::sync::atomic::Ordering::SeqCst) {
                    return responder.respond(NewSessionResponse::new(id).modes(legacy_modes("default")));
                }
                let options = set_config(&id, ("a".into(), "auto".into()));
                responder.respond(NewSessionResponse::new(id).config_options(options))
            },
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async move |req: ForkSessionRequest, responder, _cx| {
                if fork_fail {
                    return responder.respond_with_error(Error::internal_error());
                }
                let n = next_fork.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let id = SessionId::new(format!("fake-{n}"));
                remember_cwd(&id, &req.cwd);
                remember_mcp(&id, &req.mcp_servers);
                let copied = history_of(&req.session_id);
                HISTORY.lock().unwrap().push((id.to_string(), copied));
                // Like Claude: the fork keeps the source's config.
                let options = set_config(&id, config_of(&req.session_id));
                responder.respond(ForkSessionResponse::new(id).config_options(options))
            },
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async move |req: SetSessionModeRequest, responder, cx| {
                update(&cx, &req.session_id, SessionUpdate::CurrentModeUpdate(CurrentModeUpdate::new(req.mode_id.clone())))?;
                responder.respond(SetSessionModeResponse::new())
            },
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            // Like Codex: the answer carries the new options; no update notification follows.
            async move |req: SetSessionConfigOptionRequest, responder, _cx| {
                let value = serde_json::to_value(&req.value).unwrap_or_default();
                let value = value.get("value").and_then(|v| v.as_str()).unwrap_or("a").to_owned();
                let (mut model, mut mode) = config_of(&req.session_id);
                if req.config_id.to_string() == "mode" {
                    mode = value
                } else {
                    model = value
                }
                responder.respond(SetSessionConfigOptionResponse::new(set_config(&req.session_id, (model, mode))))
            },
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async move |req: ResumeSessionRequest, responder, _cx| {
                let delay = RESUME_DELAY_MS.load(std::sync::atomic::Ordering::SeqCst);
                if delay > 0 {
                    tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
                }
                if RESUME_FAILS.load(std::sync::atomic::Ordering::SeqCst) > 0 {
                    RESUME_FAILS.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
                    return responder.respond_with_error(Error::internal_error());
                }
                remember_cwd(&req.session_id, &req.cwd);
                remember_mcp(&req.session_id, &req.mcp_servers);
                responder.respond(ResumeSessionResponse::new())
            },
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async move |req: LoadSessionRequest, responder, cx: ConnectionTo<Client>| {
                remember_cwd(&req.session_id, &req.cwd);
                update(&cx, &req.session_id, text("replayed"))?;
                responder.respond(LoadSessionResponse::new())
            },
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_notification(
            async move |n: CancelNotification, _cx| {
                CANCELLED.lock().unwrap().push(n.session_id.to_string());
                Ok(())
            },
            agent_client_protocol::on_receive_notification!(),
        )
        .on_receive_request(
            async move |req: PromptRequest, responder, cx: ConnectionTo<Client>| {
                // Run the Turn off the dispatch loop so we can await the client's answers.
                let cx2 = cx.clone();
                cx.spawn(async move {
                    let cx = cx2;
                    let sid = req.session_id.clone();
                    let harness_context = req.prompt.iter().find_map(|b| match b {
                        ContentBlock::Text(t) if t.text.starts_with("<harness_context>") => Some(t.text.clone()),
                        _ => None,
                    });
                    let prompt = req
                        .prompt
                        .iter()
                        .filter_map(|b| match b {
                            ContentBlock::Text(t) if !t.text.starts_with("<harness_context>") => Some(t.text.clone()),
                            _ => None,
                        })
                        .collect::<Vec<_>>()
                        .join(" ");
                    // The user's own text: the last text block (seeds and excerpts come before it).
                    let command = req
                        .prompt
                        .iter()
                        .rev()
                        .find_map(|b| match b {
                            ContentBlock::Text(t) => Some(t.text.clone()),
                            _ => None,
                        })
                        .unwrap_or_default();
                    if req.prompt.iter().any(|b| !matches!(b, ContentBlock::Text(_))) {
                        let kinds: Vec<&str> = req
                            .prompt
                            .iter()
                            .filter(|b| !matches!(b, ContentBlock::Text(t) if t.text.starts_with("<harness_context>")))
                            .map(|b| match b {
                                ContentBlock::Text(_) => "text",
                                ContentBlock::Image(_) => "image",
                                ContentBlock::ResourceLink(_) => "resource_link",
                                ContentBlock::Resource(_) => "resource",
                                _ => "other",
                            })
                            .collect();
                        update(&cx, &sid, text(&format!("blocks: {}\n", kinds.join(","))))?;
                    }
                    let earlier = history_of(&sid);
                    remember_prompt(&sid, &prompt);
                    if let Some(names) = command.strip_prefix("env ") {
                        update(&cx, &sid, text(&format!("env: {}", env_line(names.trim()))))?;
                        return responder.respond(PromptResponse::new(StopReason::EndTurn));
                    }
                    if command.contains("echo-prompt") {
                        update(&cx, &sid, text(&format!("prompt: {prompt}")))?;
                    }
                    if command.starts_with("history") {
                        update(&cx, &sid, text(&format!("history: {}", earlier.join(" | "))))?;
                        return responder.respond(PromptResponse::new(StopReason::EndTurn));
                    }
                    if prompt.contains("<context>") {
                        update(&cx, &sid, text("seeded"))?;
                    }
                    if command.contains("show-context") {
                        update(&cx, &sid, text(&format!("context: {}", harness_context.as_deref().unwrap_or("none"))))?;
                    }
                    if command.starts_with("mcp-servers") {
                        let servers = MCP.lock().unwrap().iter().rev().find(|(s, _)| *s == sid.to_string()).map(|(_, m)| m.clone()).unwrap_or_default();
                        let desc: Vec<String> = servers
                            .iter()
                            .map(|s| match s {
                                McpServer::Stdio(s) => format!(
                                    "{}:stdio:{}",
                                    s.name,
                                    s.env.iter().filter(|e| e.name != "PATH").map(|e| format!("{}={}", e.name, e.value)).collect::<Vec<_>>().join("&")
                                ),
                                McpServer::Http(h) => format!("{}:http", h.name),
                                _ => "other".into(),
                            })
                            .collect();
                        update(&cx, &sid, text(&format!("servers: {}", desc.join(" "))))?;
                        return responder.respond(PromptResponse::new(StopReason::EndTurn));
                    }
                    if command.starts_with("mcp-list") {
                        let r = harness_mcp(&sid, None, serde_json::Value::Null).await;
                        update(&cx, &sid, text(&format!("tools: {}", r.unwrap_or_else(|e| e))))?;
                        return responder.respond(PromptResponse::new(StopReason::EndTurn));
                    }
                    if let Some(rest) = command.strip_prefix("mcp ") {
                        let (tool, args) = rest.split_once(' ').unwrap_or((rest, "{}"));
                        let args = serde_json::from_str(args).unwrap_or(serde_json::Value::Null);
                        let reply = match harness_mcp(&sid, Some(tool), args).await {
                            Ok(t) => format!("mcp: {t}"),
                            Err(e) => format!("mcp error: {e}"),
                        };
                        update(&cx, &sid, text(&reply))?;
                        return responder.respond(PromptResponse::new(StopReason::EndTurn));
                    }
                    if let Some(rest) = command.strip_prefix("spoof ") {
                        let (kind, title) = rest.split_once(' ').unwrap_or((rest, ""));
                        let (kind, raw) = match kind {
                            "execute" => (ToolKind::Execute, serde_json::json!({ "command": "echo hi" })),
                            "read" => (ToolKind::Read, serde_json::json!({})),
                            "read-outside" => (ToolKind::Read, serde_json::json!({ "file_path": "/etc/hosts" })),
                            "switch_mode" => (ToolKind::SwitchMode, serde_json::json!({ "plan": "x" })),
                            _ => (ToolKind::Other, serde_json::json!({})),
                        };
                        update(&cx, &sid, SessionUpdate::ToolCall(ToolCall::new("call-1", title).kind(kind).status(ToolCallStatus::Pending).raw_input(raw)))?;
                        let options = vec![
                            PermissionOption::new("allow", "Allow", PermissionOptionKind::AllowOnce),
                            PermissionOption::new("reject", "Reject", PermissionOptionKind::RejectOnce),
                        ];
                        let ask = RequestPermissionRequest::new(sid.clone(), ToolCallUpdate::new("call-1", ToolCallUpdateFields::new().title(title)), options);
                        let answer = cx.send_request(ask).block_task().await?;
                        let allowed = matches!(&answer.outcome, RequestPermissionOutcome::Selected(s) if s.option_id.to_string() != "reject");
                        update(&cx, &sid, text(if allowed { "spoof: allowed" } else { "spoof: rejected" }))?;
                        return responder.respond(PromptResponse::new(StopReason::EndTurn));
                    }
                    if let Some(file) = command.strip_prefix("background-job ") {
                        update(&cx, &sid, SessionUpdate::ToolCall(ToolCall::new("bg-1", "Run job").kind(ToolKind::Execute).status(ToolCallStatus::Pending)))?;
                        let note = format!("Command running in background with ID: job-1. Output is being written to: {}", file.trim());
                        let fields = ToolCallUpdateFields::new()
                            .status(ToolCallStatus::Completed)
                            .content(vec![ToolCallContent::Content(Content::new(ContentBlock::Text(TextContent::new(note))))]);
                        update(&cx, &sid, SessionUpdate::ToolCallUpdate(ToolCallUpdate::new("bg-1", fields)))?;
                        return responder.respond(PromptResponse::new(StopReason::EndTurn));
                    }
                    if command.starts_with("fault-") {
                        return fault(&cx, &sid, &command, responder).await;
                    }
                    update(&cx, &sid, text("Working on it."))?;
                    if command.contains("usage") {
                        update(&cx, &sid, SessionUpdate::UsageUpdate(UsageUpdate::new(1200, 200000)))?;
                    }
                    if command.contains("title") {
                        update(&cx, &sid, SessionUpdate::SessionInfoUpdate(SessionInfoUpdate::new().title("Fake title")))?;
                    }
                    if command.contains("write")
                        && let Some(cwd) = cwd_of(&sid)
                    {
                        use std::io::Write;
                        let mut f = std::fs::OpenOptions::new().create(true).append(true).open(cwd.join("fake.txt")).unwrap();
                        writeln!(f, "hello").unwrap();
                    }
                    if command.contains("slow") {
                        tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
                    }
                    if let Some(gate) = command.strip_prefix("gated ") {
                        for _ in 0..3000 {
                            if std::path::Path::new(gate.trim()).exists() {
                                break;
                            }
                            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                        }
                    }
                    if command.contains("crash") {
                        std::process::exit(1);
                    }
                    if command.contains("hangup") {
                        use std::os::fd::FromRawFd;
                        // SAFETY: fd 1 is our stdout; nothing writes to it after this.
                        drop(unsafe { std::fs::File::from_raw_fd(1) });
                        std::thread::sleep(std::time::Duration::from_secs(60));
                    }
                    update(
                        &cx,
                        &sid,
                        SessionUpdate::Plan(Plan::new(vec![
                            PlanEntry::new("Read prompt", PlanEntryPriority::High, PlanEntryStatus::Completed),
                            PlanEntry::new("Answer", PlanEntryPriority::Medium, PlanEntryStatus::InProgress),
                        ])),
                    )?;
                    if command.contains("tool") || command.contains("permission") {
                        let call = ToolCall::new("call-1", "Run fake tool")
                            .kind(ToolKind::Execute)
                            .status(ToolCallStatus::Pending)
                            .raw_input(serde_json::json!({ "command": "echo hi" }));
                        update(&cx, &sid, SessionUpdate::ToolCall(call))?;
                        let mut allowed = true;
                        if command.contains("permission") {
                            let options = vec![
                                PermissionOption::new("allow", "Allow", PermissionOptionKind::AllowOnce),
                                PermissionOption::new("always", "Always allow", PermissionOptionKind::AllowAlways),
                                PermissionOption::new("reject", "Reject", PermissionOptionKind::RejectOnce),
                            ];
                            let ask = RequestPermissionRequest::new(
                                sid.clone(),
                                ToolCallUpdate::new("call-1", ToolCallUpdateFields::new().title("Run fake tool")),
                                options,
                            );
                            let answer = cx.send_request(ask).block_task().await?;
                            allowed = matches!(&answer.outcome, RequestPermissionOutcome::Selected(s) if s.option_id.to_string() != "reject");
                        }
                        let status = if allowed { ToolCallStatus::Completed } else { ToolCallStatus::Failed };
                        update(&cx, &sid, SessionUpdate::ToolCallUpdate(ToolCallUpdate::new("call-1", ToolCallUpdateFields::new().status(status))))?;
                    }
                    update(&cx, &sid, text(" Done."))?;
                    responder.respond(PromptResponse::new(StopReason::EndTurn))
                })
            },
            agent_client_protocol::on_receive_request!(),
        )
        .connect_to(Stdio::new())
        .await?;
    if ignore_eof {
        tokio::time::sleep(std::time::Duration::from_secs(3600)).await;
    }
    Ok(())
}
