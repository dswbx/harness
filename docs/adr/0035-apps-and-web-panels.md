# Apps and Web panels: Harness-owned processes shown in a Panel

Agents build web apps. Before this, an Agent started its dev server with its own shell tool. The Harness only watched that process (`acp/jobs.rs`) and never stopped it, so it outlived the Harness and kept its port. Nothing showed the app to the user.

**Decision:** an **App** is a process of one Session that the Harness starts, watches and stops, bound to a localhost port. The user sees it in an **App panel** (`app:<id>`). When the Harness quits, every App stops. A stopped App's panel shows a centered **Start** button.

Example: the user asks for a todo app. The Agent writes the files in `<session dir>/apps/todo-app/`, calls `app_create { name: "Todo app", command: "npm run dev -- --port $PORT" }` and then `app_start`. The Harness picks a free port, starts the command, waits until the port answers, and the panel shows the app.

**Definition in the Session Log, state outside it** (the same split as Terminals, ADR 0017). `AppDefined { app: AppDef, created }` and `AppRemoved { id }` are logged (additive, ADR 0021). The newest `AppDefined` per id wins. `created` is true only for a new App, so a View opens its panel (once, and only when the Event is newer than the View). The run state (`AppInfo`: `stopped`, `starting`, `running`, `exited { code }`, `failed { reason }`, ports, `url`) is live only: `ListApps` and `AppEvent::AppsChanged`. Log lines are in memory (256 KB per App, ANSI stripped): `AppLogRead { from }` with a cursor, and `AppLogChanged` (at most every 200 ms). The fold of the Events is `@harness/api` `stepApps` (ADR 0012).

- `AppDef { id, name, command?, folder, port?, env }`. `id` is the slug of the name, unique in the Session. `folder` is below `<session dir>/apps/` (`session`) or below the primary Workspace Folder (`workspace`, no `..`).
- No `command`: a **port-only App**. The Harness runs nothing and only checks the port (the user runs the server). Start checks again.
- `port` empty: the Harness binds `127.0.0.1:0` for a free port, passes it as `$PORT` (with `HOST=127.0.0.1`, `BROWSER=none`), and uses the same port again on restart while it runs. If the command ignores `$PORT`, `lsof` on the process group finds the port it listens on, and a `harness` log line says so.
- Ready: a TCP connect every 250 ms. After 60 s it is `failed` ("nothing listens on <port>"); the process keeps running so its logs stay visible.

**Harness-owned processes.** An App runs in its own process group. Stop sends SIGTERM to the group, then SIGKILL after 3 s. `Harness::shutdown` stops every App; archive and delete stop the Session's Apps (AGENTS.md shutdown rule). Unarchive does not start them. There is no auto-start on launch: after a relaunch the panel shows Start.

**Supervisor and pid sweep.** A crash or `kill -9` of the Harness skips shutdown. Two nets:

1. **Supervisor.** The command runs as `harness app-run --parent <pid> -- sh -c <command>` (a subcommand of the app binary, like `mcp-shim`; `harness-app-run` in tests). It leads the group and waits for the App. It polls `getppid()` every 200 ms: when the Harness is gone, the process was re-parented, so it ends its group (SIGTERM, 3 s, SIGKILL).
2. **Pid sweep.** Each running App has a file `<data dir>/run/apps/<session>-<id>.json` (`pgid`, start time, command), removed on stop. On launch the Harness ends a left-over group only when `ps -o lstart=,command=` still matches the file (pids are reused).

**Reverse proxy and bridge.** Each running App (port-only ones too) gets a proxy on `127.0.0.1:<proxy_port>` (hyper). The panel shows the proxy, `AppInfo.url = http://localhost:<proxy_port>/`, never the App's port.

- It forwards each request with `Host: localhost:<app_port>`. Upgrades (the Vite HMR WebSocket) become a raw TCP tunnel.
- In `text/html` responses up to 8 MB it adds `<script src="/__harness/bridge.js">` after `<head>`. Larger pages pass through without it. It drops `X-Frame-Options` and CSP `frame-ancestors`, so any dev server can show in a frame.
- The bridge script (`apps/bridge.js`) sends the page's console lines, errors and unhandled rejections to `POST /__harness/console` (log lines with source `console`), and posts `{ harness: "app", type: "location", href, title }` to the parent on load and on each navigation. The App panel shows that path in its header.
- The Agent reads the same log with `app_logs`, browser console included. The output is marked as App output (untrusted).

**Primitives** (`mcp/app_tools.rs`). `app_create` and `app_start`/`app_restart` run a shell command: tool kind `execute`, so they follow the permission mode (`acp::authorize`). `app_stop`, `app_remove`, `app_list` and `app_logs` touch only the Session's own Apps and do not ask. A user's click on Start is a Command and never asks. Edits inside `<session dir>/apps/` need no permission, like `panels/` (ADR 0023). `harness_info` gives `apps_dir` and the Apps.

**App panel and Web panel.** The App panel is a Panel family with prefix `app` (`features/apps/panel.tsx`, ADR 0025). Its ids are stored in layouts: never rename them. Its instances come from the fold (`ChatState.apps`); `useApps` lists the state, only for a Session that has Apps. The Stripe icon's dot shows the state: green running, amber starting, red failed or exited, none stopped (`PanelStatus.dot` takes a tone, `"ok" | "busy" | "error"`, besides `true` for "changed"). The body by state: Start button and command (stopped), spinner and open logs (starting), the page (running), the reason, last log lines and Restart (exited, failed), "Nothing listens on localhost:<port>" and Retry (a port-only App that failed). The header has the state dot, the name and the menu (Copy URL, Remove app). A footer has a Console toggle, the port (with a tooltip for the proxy port) and Restart, Reload and Stop where they apply. There is no Open in browser: a future bridge to Session State needs the panel as the page's parent. The console drawer (the logs, tagging browser console lines) sits above the footer and drags by its top edge; `harness.apps.logs.{session}#{name}` keeps `{v:1, open, height}` (old builds kept `on`/`off`, which still loads). Panel windows (ADR 0032) work without extra code.

The page shows in `features/web/WebSurface.tsx`, a **Web panel** body: an iframe with `sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"` (no top navigation). The proxy origin differs from the app's origin, so `allow-same-origin` gives the page its own storage, not ours. It takes a bridge message only when `event.source` is the frame's window and `event.origin` is the origin of its `url`. The Tauri CSP allows `frame-src http://localhost:* http://127.0.0.1:*`.

**Built-in browser, later.** A browser tab will be another Web panel (likely a family `web:<id>`) on the same `WebSurface`. Only `WebSurface` knows how a page is drawn, so a later move from an iframe to a native child webview (many sites refuse frames; Agent automation needs real access) stays inside it. Browser tools for the Agent can take an App id or a URL, so the Agent can test its own App with them.

**Changes from the plan** (`docs/plans/agent-apps.md`):

- The reverse proxy is in v1, not with the browser: it gives console capture, the current path, and framing of servers that forbid it.
- `app_create` with the name of an existing App changes that App (`created: false`) instead of failing.
- The supervisor polls `getppid()` (200 ms) instead of kqueue `NOTE_EXIT` or `PR_SET_PDEATHSIG`: one code path on macOS and Linux, no `unsafe`.
- `app_create`/`app_start` follow the permission mode instead of always asking.
- Pid files are in `<data dir>/run/apps/`, not in the Session Directory, so one sweep finds them all.

**To check in the real app.** The spike was not written down. Check in a release build: no mixed-content block for the `http://localhost` frame under `tauri://localhost`, no Tauri IPC from the frame, and HMR through the proxy.

**Links.** On macOS `links.rs` `on_navigation` also sees frame loads. It keeps a running App's proxy URL (`http://localhost` or `127.0.0.1`, `Apps::is_proxy_port`) in the webview; other `localhost` ports still open in the browser. So a plain link to the proxy cannot replace the chat, `features/apps/appLinks.ts` catches clicks on such links (capture phase, once per View) and opens the App panel; a modifier or middle click opens the browser.

**Consequences.** Each running App holds two ports and a proxy task. Log lines are lost when the Harness quits. An App the Agent starts with its own shell is still only watched; the prompt (`prompts/harness.md`) tells it to use `app_create` instead.
