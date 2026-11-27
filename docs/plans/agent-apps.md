# Apps and Web panels plan

Status: built. Design: [ADR 0033](../adr/0033-apps-and-web-panels.md). Built-in browser: later, but this plan fixes the shared parts now. Final decisions: the reverse proxy is in v1; `app_create` and `app_start` follow the permission mode (tool kind `execute`); see "Decisions" at the end.

**Directories:** `crates/harness-core` (new `apps/`, `api/`, `host/`, `session/`, `mcp/`, `permissions.rs`, `prompts/harness.md`, tests), `crates/harness-tauri` (`tauri.conf.json` CSP, `main.rs`/`cli.rs` for the `app-run` subcommand, shutdown), `packages/api` (client, generated, mock, `STORAGE_KEYS`), `packages/frontend-chat` (new `features/apps/`, new `features/web/`, `shell/panels.ts`), `docs/` (ADR, GLOSSARY).

## Goal

The Agent builds a web app (default: in the Session Directory) and shows it in a Panel. The Panel maps to a localhost port and renders the app. The Harness owns the process: quit the Harness, the app and its port die. Open the Panel again later: it shows a centered **Start** button.

Example: the user asks "build a small todo app". The Agent writes files into `<session dir>/apps/todo/`, calls `app_create { name: "todo", command: "bun run dev --port $PORT" }`, then `app_start`. The Harness picks port 51234, starts the command, waits until the port answers, and opens the Panel `app:todo` with the app inside.

## Terms (for GLOSSARY)

- **App**: a long-running process of one Session that the Harness starts, watches and stops, bound to a localhost port. Defined by name, command, folder, port. Either "managed" (has a command) or "port-only" (no command: the Panel only points at a port the user runs by hand).
- **Web panel**: a Panel that shows a web page in a frame. An **App panel** is a Web panel bound to an App. A **Browser tab** (later) is a Web panel bound to a free URL. Both share one body component (`WebSurface`).

Avoid: "server", "preview", "dev server" as type names.

## Context (what exists)

- Terminals: `terminal.rs` (PTY, kills only the shell pid, no process group; ADR 0017). Live outside the Session Log, `ListTerminals` + `AppEvent::TerminalsChanged`. This is the pattern for live App status.
- Process groups: `proc.rs:242` `process_group(0)` + `GroupGuard` `killpg` SIGTERM then SIGKILL. Reuse for Apps.
- Shutdown: `Harness::shutdown` (`host/mod.rs:243`, `shutdown_once` :258) kills Terminals, stops MCP, then per Session `shutdown_stop`. `Session::stop_processes` (`session/mod.rs:626`) runs on archive/delete. AGENTS.md: a new per-Session background process belongs in both.
- Agent background shells (`acp/jobs.rs`) are only observed, never killed. A dev server the Agent starts with its own Bash tool can outlive the Harness. That is the main reason Apps must be Harness-owned.
- Panels dir + permission default: `panels.rs`, `permissions.rs:250` (edits inside `panels/` need no permission).
- Html frames: `harness-frame:` scheme, `sandbox="allow-scripts"`, `connect-src 'none'` (`UiHtml.tsx:145`). Not usable for apps. App CSP: `frame-src harness-frame: http://harness-frame.localhost` only.
- Panel contract (ADR 0025): `definePanel`, families (`slot:<id>`), stored ids never change. Panel windows (ADR 0032) work for any Panel, so App panels pop out for free.

## 1. Core: `apps/` module

**Definition in the Session Log, live status outside it** (same split as Terminals; Views render from the log, ADR 0003; additive, ADR 0021).

- Events: `AppDefined { app: AppDef, created }` (create or change; last one wins; `created` true for a new App), `AppRemoved { id }`.
- `AppDef { id, name, command: Option<String>, folder: AppFolder, port: Option<u16>, env: BTreeMap }`.
  - `AppFolder::Session { path }` → `<session dir>/apps/<path>` (default `path` = id). `AppFolder::Workspace { path }` → inside the primary Workspace Folder.
  - `port: None` = Harness picks one. `Some(p)` = fixed (needed for port-only Apps).
- Live: `AppInfo { id, state: Stopped | Starting | Running | Exited { code } | Failed { reason }, url, app_port, proxy_port }`. Command `ListApps { session_id }`, `AppEvent::AppsChanged { session_id }`.
- Commands: `AppStart`, `AppStop`, `AppRestart`, `AppRemove`, `AppLogRead { app, from }` (cursor into a 256 KB ring buffer, ANSI stripped). `AppEvent::AppLogChanged` (debounced 200 ms, live only).

**Run.**

- Port: bind `127.0.0.1:0` to get a free port. Keep it in memory per App and try the same port again on restart, so the Panel URL stays stable while the Harness runs.
- Env: login-shell PATH, `stripped_env`, plus `PORT=<port>`, `HOST=127.0.0.1`, `BROWSER=none` (stops `vite --open` and CRA from opening a browser), plus `def.env`.
- Spawn: `sh -c <command>` via the supervisor (below), own process group, stdout+stderr piped into the ring buffer.
- Ready: poll a TCP connect to `localhost:<port>` every 250 ms. Ready → `Running`. Timeout 60 s → `Failed { "nothing listens on <port>" }`, process kept running so logs stay visible.
- Port fallback: if the command ignores `$PORT`, find listening ports of the group with `lsof -a -g <pgid> -iTCP -sTCP:LISTEN` (lsof is already used in `jobs.rs`) and use the first one. Report it, so the Agent can fix the command.
- Port-only App: no process. `Start` is replaced by a probe: `Running` when the port answers, else `Stopped`.

**Stop and cleanup (the hard rule).**

- `stop`: `killpg` SIGTERM, 3 s, SIGKILL (same as `GroupGuard`).
- `Harness::shutdown_once`: `apps.stop_everything()` next to `terminals.kill_everything()`.
- `Session::stop_processes` (archive, delete): stop that Session's Apps.
- Crash or `kill -9` of the Harness: shutdown never runs. Two nets:
  1. **Supervisor.** Spawn through `harness app-run --parent <pid> -- sh -c <command>` (a subcommand of the Harness binary, like `mcp-shim`). It becomes the group leader, starts the child, and polls `getppid()` every 200 ms (built: one code path for macOS and Linux, instead of kqueue or `PR_SET_PDEATHSIG`). When the Harness dies, it kills its group.
  2. **Pid sweep on launch.** Write `<data dir>/run/apps/<session>-<id>.json { pgid, started, command }`. On launch, kill a group only when its leader's start time and command still match (pid reuse is real).
- No auto-start on launch. Panels show **Start** after a relaunch.

**Tests** (`tests/apps.rs`, a tiny test binary that listens on `$PORT`): start → Running; stop kills the grandchild too; shutdown stops all; archive stops the Session's Apps; ignores `$PORT` → port found by lsof; never listens → Failed after a short test timeout; supervisor kills group when parent dies; old log without App Events loads (no-op, but pin it).

## 2. Harness MCP Primitives

Primitives (Rust, ADR 0002), in `mcp/app_tools.rs`, registered in `tools.rs primitives()`:

| Tool                                                                                               | What it does                                                                                                |
| -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `app_create { name, command?, folder?: "session"\|"workspace", path?, port?, env?, open? = true }` | Logs `AppDefined`. An existing name changes that App (`created: false`). Returns id, absolute folder, port. |
| `app_start { id }`                                                                                 | Starts, **waits until Running or Failed**, returns url or the reason + last 40 log lines.                   |
| `app_stop`, `app_restart`, `app_remove`                                                            | As named.                                                                                                   |
| `app_logs { id, tail?, source? }`                                                                  | Last lines, ANSI stripped, browser console included.                                                        |
| `app_list`                                                                                         | Defs + live state.                                                                                          |

- Permission: `app_create`, `app_start` and `app_restart` run a shell command: tool kind `execute`, so they **follow the permission mode**. The others do not ask. A click on **Start** by the user is a Command and never asks.
- Edits inside `<session dir>/apps/` need no permission (extend the `panels/` default in `permissions.rs`). `execute` (e.g. `bun install`) still asks.
- `harness_info` returns `apps_dir` and the Apps.
- `prompts/harness.md` (keep short): "To run a web app for the user, use `app_create` + `app_start`. Make it listen on `$PORT`. Do not start dev servers with your shell: they outlive the Harness. Build new apps in `apps_dir` unless the user asks for the Workspace."

## 3. Rendering and CSP

- Body: `<iframe src="<AppInfo.url>" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads">`. The proxy origin (`http://localhost:<proxy_port>`) differs from the Harness origin, so `allow-same-origin` gives the app its own storage and cookies, not ours.
- CSP: add `http://localhost:* http://127.0.0.1:*` to `frame-src`. Nothing else.
- Links that leave the app (`target=_blank`) go through `links.rs` to the default browser.
- To check in a spike (release build, WKWebView), before any code:
  1. `tauri://localhost` parent with an `http://localhost` frame: no mixed-content block.
  2. The frame cannot call Tauri IPC (`webkit.messageHandlers.ipc` is visible in any frame, see `docs/explorations/2026-11-04-html-frame-csp.md`). Tauri 2 must reject the frame's origin.
  3. Vite HMR WebSocket works inside the frame.
  4. An app that sends `X-Frame-Options: DENY`: the proxy drops that header (and CSP `frame-ancestors`), so it shows.

## 4. Frontend: App panels

- Panel family `app` in `features/apps/panel.tsx` (`definePanelFamily`, ids `app:<id>`, placement right). Ids are persisted: never rename. Instances come from `AppDefined`/`AppRemoved` in the fold; live state from `ListApps` + `AppsChanged`.
- Status: dot green Running, amber Starting, red Failed/Exited, none Stopped.
- Header (`PanelHeader`): state dot, name, `localhost:<port>` (or the page's path from the bridge), actions: Reload, Open in browser, Restart, Stop, Logs toggle. ⋮ menu: Remove app, Copy URL.
- Body by state:
  - **Stopped** (also after relaunch): centered button "Start <name>", command in small mono text under it.
  - **Port-only, nothing listens**: "Nothing listens on localhost:<port>" + Retry.
  - **Starting**: centered spinner "Waiting for localhost:<port>…", Logs open below.
  - **Running**: `WebSurface`.
  - **Exited / Failed**: exit code or reason, last log lines, **Restart** button.
- Logs: a bottom drawer in the panel, plain text in `ScrollArea`, follows `AppLogChanged`; browser console lines are tagged. Open state: `harness.apps.logs.{session}#{name}`.
- Auto-open on `AppDefined { created: true }` newer than the View, once, like `slotToAutoOpen`.
- Panel windows: no extra work (ADR 0032).
- Mock: `@harness/api/mock` handlers for the App commands; the fixture Session has three Apps (running page `app/public/mock/app-todo.html`, one that exits with code 1, one port-only), and the `/app` magic prompt creates one, so every state can be previewed.

## 5. Built-in browser alignment (decide now, build later)

- `features/web/WebSurface.tsx`: `{ url, title, reloadKey, onLocation? }`. App panels use it now. Browser tabs use it later. Only this component knows how the page is drawn.
- Backend v1: iframe. Browser later will likely need a **native child webview** (Tauri multi-webview), because many sites refuse frames and Agent automation (screenshot, click, read DOM) needs real access. Its cost: a native view sits above all HTML, so menus and dialogs over it need care. `WebSurface` keeps that swap local.
- Same lifecycle rules: Browser tabs are a family `web:<id>`, stored ids, Panel windows, popout. Agent tools later (`browser_open`, `browser_screenshot`) take an App id or a URL, so the Agent can test its own App with the same tools.
- Built in v1: a Harness reverse proxy in front of each App (one origin we control). It injects a bridge script for URL tracking and console capture (screenshots later). The `url` the Panel gets comes from the core (`AppInfo.url`).

## Order

1. Spike (section 3 checks + supervisor parent-death on macOS). Note in `docs/explorations/`.
2. Core `apps/` + Commands/Events + shutdown + tests. `bun run gen-ts`.
3. MCP Primitives + permissions + prompt.
4. `@harness/api` client + mock.
5. App panel family + `WebSurface` + preview in mock.
6. ADR 0033, GLOSSARY, AGENTS.md (Apps in the shutdown rule).

## Decisions

1. Agent edits in `apps/` without asking: yes, like `panels/`.
2. `app_create`/`app_start`: follow the permission mode (tool kind `execute`); the user's Start click never asks.
3. Port: random, reused while the Harness runs.
4. Apps on archive: stop. On unarchive: they stay stopped.
5. Shared Artifacts: an App is not shared across Sessions in v1.
6. Logs: plain text in v1.
7. Reverse proxy: in v1 (also for port-only Apps; HTML over 8 MB passes through without the bridge).
