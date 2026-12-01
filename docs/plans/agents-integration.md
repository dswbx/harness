# Agents integration plan

Status: proposed. Design canvas: https://claude.ai/artifact/GxWhx3gG8poSGDXRUj1uZh (Agents settings, update notices, per-Agent settings, accounts, pickers). ADR 0033 (to write) records the account and settings rules. ADR 0007 gets an addendum for periodic update checks.

**Directories** (worktree `.claude/worktrees/agents-integration-improvements-4038a5`):

- `crates/harness-core`: `agents.rs`, `agent_quirks.rs`, new `agent_prefs.rs`, new `agent_updates.rs`, `acp/process.rs`, `acp/mod.rs`, `acp/restore.rs`, `conformance.rs`, `session/mod.rs`, `session/meta.rs`, `host/create.rs`, `host/dispatch/agents.rs`, `host/mod.rs`, `sub_sessions.rs`, `terminal.rs`, `http.rs`, `library.rs`, `api/*`, `tests/*`.
- `crates/fake-agent`: one new trigger.
- `crates/harness-tauri`: `lib.rs` (start the update loop, system notification).
- `packages/api`: `client/app.ts`, `contract/frontend.ts` (`AgentSwitch`), `mock/*`, `platform/storageKeys.ts`.
- `packages/ui`: new primitives `tabs`, `switch`, `table`, `breadcrumb`, `progress`.
- `packages/frontend-chat`: `features/prompt/ConfigBar.tsx` (group headers in the Agent menu).
- `app/src`: `settings/` (Agents panel rewrite), `session-header/`, `platform/toast.tsx`, `shell/Shell.tsx`, `composer/`, `quick/`, `overlay/useQuickDraft.ts`, `platform/transport.ts`.
- `docs/`: ADR 0033, ADR 0007 addendum, `GLOSSARY.md`, this plan.

## Context

Facts from the code (2026-12-01):

- **Install records.** `agents.json` holds `AgentInfo` (`api/agents.rs:8-22`). `version` is the registry version written at install (`agents.rs:257`). `install()` (`agents.rs:211-285`) installs side by side, runs the conformance check, keeps `install.previous`, then prunes every other version dir (`agents.rs:280-283`). The comment says running Agents keep their files until they exit. That holds for an open binary, not for npx/uvx installs, which load files lazily.
- **Registry.** `registry()` / `entries()` (`agents.rs:156-191`) read `registry-cache.json`. It is fetched only on `ListRegistry { refresh: true }` or when missing. Two refreshes at the same time write the same `.tmp` file. The UI marks an update as `reg.version !== a.version` (`settings/agents/InstalledList.tsx:41-42`).
- **Remembered config.** `agent-config.json` maps Agent id → ACP config option id → last value (`agents.rs:86-143`), applied on a new Agent Session (`acp/restore.rs:407-432`). It is ACP config, not env. Reuse its storage pattern (`persist::JsonFile`), not the file.
- **Custom Agent env** lives in `AgentInfo.env`. A registry install overwrites `env` with the recipe's env (`agents.rs:255`), so user env cannot live there.
- **Version of a running Session.** `spawn_agent` takes the current install record at every process start (`acp/process.rs:506-507`). `meta.agent` is only a fallback for a removed Agent. A running process keeps its version until it exits: idle stop (15 min with no View, `host/mod.rs:22`), crash, restart after sign-in (`process.rs:376`), archive, or app quit. The next prompt starts the new version and resumes the Agent Session.
- **Launch env.** `launch_args` (`process.rs:475-495`) builds `/usr/bin/env` argv: `-u` per `agent_quirks::stripped_env()` var, `PATH=`, `extra_env()` (quirks), `spec.env`, `overrides`, then the command. Every value is in argv, so `ps` shows it.
  - `stripped_env` (`agent_quirks.rs:297-303`) strips host `CLAUDE*` (keeps `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CONFIG_DIR`) and `ANTHROPIC_BASE_URL`.
  - `launch_args` is also used by the conformance check (`conformance.rs:64`, throwaway HOME/XDG) and terminal sign-in (`session/mod.rs:286-298`). `open_auth_terminal` (`session/mod.rs:262-281`) writes `export` lines into a temp `.command` script. Terminals strip the same vars (`terminal.rs:352`).
- **`AcpAgentConfig::envs`** (agent-client-protocol 3.5.0, `acp_agent.rs:93`) sets env on the child process, which keeps values out of argv.
- **Agent names in core** are allowed only in `agent_quirks.rs` and `agents.rs` (`tests/agent_names.rs:7-10`, case-insensitive). So `CLAUDE_CONFIG_DIR` and `CODEX_HOME` may appear only there.
- **Keychain.** `library.rs:10-40`: `Secrets` trait, `Keychain` (service `dev.dswbx.harness.mcp`, key `<server>/<KEY>`), `MemorySecrets` for tests. `Options.secrets` (`host/mod.rs:39-40`). Calls run on the blocking pool (`session/shared.rs:45-50`).
- **Auth** is per Session. `report_auth_required` logs `AuthRequired` (`acp/mod.rs:193-209`); `WarmUp` also reports it. `AuthInTerminal` / `OpenAuthTerminal` use the auth methods of the last `initialize` (`process.rs:359-372`). The conformance check runs in a throwaway HOME (`conformance.rs:44-64`), so its `auth_required` says nothing about the user's real sign-in.
- **App self-update** (`crates/harness-tauri/src/updates.rs`): checks at launch and hourly (`spawn_checks`, 77-89), one at a time behind a mutex. Tauri `watch_attention` (`lib.rs:272-316`) handles dock badge and notifications.
- **AppEvents** (`api/app_event.rs`): `AgentsChanged` is emitted only after agent Commands (`host/mod.rs:307-311`). A background job must emit it itself.
- **UI.** `SettingsDialog.tsx:47-58` (NAV), panels at 170-176. `AgentsPanel.tsx` holds install, act and remove state; children `InstalledList`, `RegistryList`, `CustomAgentForm`; helpers in `agents.ts` (`checkLine`, `parseEnvLines`). Gear menu: `SessionHeader.tsx:234-260`. Toast announcements have one action, are one click target and close after 8 s (`platform/toast.tsx:27,44,116-140`). `@harness/ui` has no Tabs, Switch, Table, Breadcrumb or Progress.
- **Pickers.** `AgentField.tsx` uses `Picker`; `PickItem.section` gives group headings. `useComposerCatalog.ts` uses `pickStart` (`quick/startSession.ts:36-43`). The overlay stores the last Agent as a raw id in `harness.overlay.agent` (`startSession.ts:46`, `storageKeys.ts:39`, pinned in `storageFormats.hook.test.tsx:18`). `AgentSwitch` is `{ agents: {id,name}[], current, locked?, onPick }` (`contract/frontend.ts:28-35`), rendered by `AgentModelMenu` (`ConfigBar.tsx:170`), built in `useQuickLifecycle.ts:78-91` and `overlay/useQuickDraft.ts:127-138`.
- **Sessions.** `SessionMeta.agent` is an `AgentInfo` snapshot (`session/meta.rs:18`). `create_session` (`host/create.rs:14-50`) has the user's `folder` before `prepare_workspace` (a Worktree folder is inside the data dir). Sub Sessions: `pick_agent` / `find_agent` (`sub_sessions.rs:172-200`) match by id or name; child created at `sub_sessions.rs:115-133`. Resume, load and fork all go through `ensure_conn` → `spawn_agent`, so env resolved there covers every path.
- **Mock** starts with no installed Agents (`mock.ts:64`). Every Command needs a handler (`mock/handlers/types.ts:11`) and a row in `mock/commands.test.ts`.

## Rules

- Agent knowledge stays in the core. Agent-specific facts live only in `agent_quirks.rs`: the option catalog, which env var holds a config folder, the Agent's default folder. `app/` and Frontends render generic data. `AgentSwitch` stays generic.
- Env precedence, later wins:
  1. host env, minus `stripped_env`
  2. `PATH`
  3. Harness quirk env
  4. launch spec env (registry recipe or Custom Agent)
  5. Agent-level values (catalog options, then env rows for all accounts)
  6. account values (account folder var, then that account's env rows)
  7. call overrides (check HOME, auth method env)

  A name the user sets is never stripped.
- Settings and env changes apply to new Agent processes. Running ones keep old values until restarted.
- Account `None` in `session.json` means "the Agent's own default, nothing set", not "the default account". Old Sessions keep resuming against the folder they were created with.
- Held Agents never update. A failed check keeps the old version.

## Data model

All new files are JSON in the data dir, through `persist::JsonFile` (a corrupt file is moved aside with a notice), `serde(default)` on every field, `v: 1`. Later phases add fields with `serde(default)`, so a file from an earlier phase loads as is.

**`agent-settings.json`** (user choices). New module `agent_prefs.rs`, `AgentPrefs` store on `Shared` (`RwLock`, memory updated only after the save):

```rust
struct AgentSettingsFile { v: u32, updates: UpdatePrefs, agents: BTreeMap<String /*agent id*/, AgentPrefs> }
struct UpdatePrefs {
  check_every: CheckEvery,    // hourly | every_6h | daily | manual; default every_6h
  notify: UpdateNotify,       // badge | badge_toast | system; default badge_toast
  auto_install: AutoInstall,  // off | patch | all; default off
}
struct AgentPrefs {
  skipped_versions: Vec<String>,                    // phase 2
  options: BTreeMap<String /*option id*/, String>,  // phase 3
  env: Vec<EnvVar>,                                 // phase 3
  accounts: Vec<AgentAccount>,                      // phase 4
  default_account: Option<String>,                  // phase 4
  rules: Vec<AccountRule>,                          // phase 4
}
struct EnvVar { name: String, value: String /*"" when secret*/, secret: bool, account: Option<String> /*None: all accounts*/ }
struct AgentAccount { id: String, name: String, home: AccountHome }
enum AccountHome { Inherit /*nothing set*/, Managed /*<data dir>/agent-homes/<agent>/<account>/*/, Folder { path: String } }
struct AccountRule { glob: String, account_id: String }
```

- Secrets go to the Keychain through a second `Secrets` instance: `Options.agent_secrets`, service `dev.dswbx.harness.agent-env` (make `Keychain` carry its service). Key: `<agent id>/<account id or *>/<NAME>`. Never on disk.
- Prefs of a removed Agent are kept, so a reinstall gets them back.

**`agent-state.json`** (machine state, not settings):

```rust
struct AgentStateFile {
  v: u32,
  checked_ms: Option<i64>,
  later: BTreeMap<String, String /*version*/>,
  failed: BTreeMap<String, String /*version whose check failed*/>,
  auth: BTreeMap<String, BTreeMap<String /*account id*/, AuthSeen { state: AccountAuth, at_ms: i64 }>>, // phase 4
}
```

**`session.json`**: `SessionMeta.account: Option<String>` with `#[serde(default, skip_serializing_if = "Option::is_none")]`. `SessionSummary.account_id: Option<String>`. The Session Log does not change.

**Option catalog**: data in `crates/harness-core/agent-options.json`, keyed by registry id, loaded by `agent_quirks.rs` with `include_str!`:

- `agent_quirks::catalog(registry_id) -> Vec<AgentOptionDef>`
- `home_env(registry_id) -> Option<&'static str>`: `CLAUDE_CONFIG_DIR` for `claude-acp`, `CODEX_HOME` for `codex-acp`
- `default_home(registry_id) -> Option<&'static str>`: `~/.claude`, `~/.codex`

Custom Agents get none of these. Claude entries (verify each against current docs before merge):

- Experimental: `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` (switch, `1`)
- Model and limits: `CLAUDE_CODE_MAX_OUTPUT_TOKENS` (number), `MAX_THINKING_TOKENS` (number; check that claude-agent-acp does not set it), `BASH_DEFAULT_TIMEOUT_MS` (number, ms)
- Privacy: `DISABLE_TELEMETRY` (switch), `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` (switch)

Codex: none at first. `CODEX_HOME` with codex-acp is unverified: smoke test it.

**App setting** `AppSettingKey::QuickAgent` → `quick-agent.json`: `{"mode":"last"}` or `{"mode":"fixed","agent_id":"…","account_id":"…"}`. Missing means last used.

**Web storage**: keep `harness.overlay.agent` as a raw Agent id. Add `app("harness.overlay.account", "app/quick")`, a raw account id. Older builds ignore it.

## Env assembly (`acp/process.rs`)

Replace `launch_args` with `launch(spec, path, layers) -> Launch { unset: Vec<String>, env: BTreeMap<String,String>, program: String, args: Vec<String> }`:

1. `env` = `PATH` → `extra_env()` → `spec.env` → `layers.agent` → `layers.account` → `layers.overrides` (later insert wins).
2. `unset` = `stripped_env()` minus the keys of `env`, so explicit user values pass through.
3. argv to `/usr/bin/env` = `-u` pairs, then program and args. Values go through `AcpAgentConfig::envs(env)` (spawn and conformance) or `CommandBuilder::env` (terminal sign-in). Nothing secret is in argv.

`layers` come from `AgentPrefs::layers(agent, account: Option<&str>) -> anyhow::Result<Layers>`, on the blocking pool (Keychain):

- **agent**: each catalog option value (option → `def.env`), then env rows with `account: None`. Secrets read from the Keychain; a missing secret is skipped with a warning.
- **account** (phase 4): `home_env` = the resolved folder (`Managed` is created on first use; `Inherit` sets nothing), then rows with `account: Some(id)`.

Call sites:

- `spawn_agent` (`meta.account`). Records `LaunchStamp { version, digest }` on `AgentConn`; digest = sha256 of sorted env pairs, for "stale" detection.
- `terminal_auth` / `auth_in_terminal` / `open_auth_terminal`: same layers, so a sign-in writes into the account's folder. The `.command` script reads secrets at run time with `security find-generic-password -s dev.dswbx.harness.agent-env -a <key> -w`; no secret is written into it.
- `conformance::check` stays without user layers (clean install check).

## Commands and AppEvents (`crates/harness-core/src/api`)

**Phase 2**

- `GetAgentUpdates` → `CommandResult::AgentUpdates { updates: AgentUpdates }`
- `CheckAgentUpdates`: refresh the registry, compare, emit.
- `UpdateAgents { agent_ids: Vec<String>, #[serde(default)] now: bool }`: queue; wait while a Session of that Agent works unless `now`.
- `DismissAgentUpdates { agent_ids }` ("Later": `later[agent] = latest`).
- `SkipAgentVersion { agent_id, version, skip }`
- `SetAgentUpdatePrefs { prefs: UpdatePrefs }`
- Types:

  ```rust
  enum AgentUpdateState { Available, Waiting { sessions: u32 }, Downloading { percent: Option<u8> }, Checking, Updated, Failed { error: String } }
  struct AgentUpdate { agent_id, name, icon: Option<String>, current: String, latest: String, patch: bool, held: bool, skipped: bool, later: bool, state: AgentUpdateState }
  struct AgentUpdates { prefs: UpdatePrefs, checked_ms: Option<i64>, checking: bool, error: Option<String>, updates: Vec<AgentUpdate>, skipped: BTreeMap<String, Vec<String>> }
  ```

- `AppEvent::AgentUpdatesChanged { updates: AgentUpdates, announce: Option<UpdateNotify> }`. `announce` is set once per finished check that found updates that are not held, skipped or "later".

**Phase 3**

- `GetAgentSettings { agent_id }` → `AgentSettings { settings: AgentSettingsInfo { catalog, options, env: Vec<EnvVarView { name, value, secret, has_value, account }>, spec_env, harness_env, processes } }`. `harness_env` is the quirk env, so the UI can warn when a row overrides it.
- `SetAgentOptions { agent_id, values: BTreeMap<String, Option<String>> }` (`None` = back to the Agent's default).
- `SetAgentEnv { agent_id, env: Vec<EnvVar>, #[serde(default)] secrets: BTreeMap<String /*"<account|*>/<NAME>"*/, String> }`. A missing secret keeps the stored one, as in `SaveMcpServer`. Names must match `^[A-Za-z_][A-Za-z0-9_]*$`. `PATH` is refused.
- `ListAgentProcesses { agent_id: Option<String> }` → `AgentProcesses { processes: Vec<AgentProcessInfo { session_id, title, agent_id, working: bool, stale: bool }> }`. `stale` = the stamp differs from what a new launch would get.
- `RestartAgentProcesses { session_ids }` → `AgentsRestarted { restarted, skipped }`. Idle ones get `slot.restart("restarted for new Agent settings")`; working ones are skipped.
- Settings saves emit `AgentsChanged`.

**Phase 4**

- `ListAgentAccounts` → `AgentAccounts { agents: Vec<AgentAccountsInfo { agent_id, home_env: Option<String>, default_home: Option<String>, accounts: Vec<AccountInfo { id, name, home, home_path, is_default, auth: AccountAuth /*unknown|ready|needs_sign_in*/, auth_ms, sessions: u32 }>, rules }> }`. With no stored accounts it lists one implicit `{ id: "default", name: "Default", home: Inherit }`.
- `SaveAgentAccount { agent_id, account }`: empty id → slug of the name; `"default"` is reserved for the implicit one (can be renamed, keeps the id). A folder equal to `default_home` is stored as `Inherit`.
- `RemoveAgentAccount { agent_id, account_id }`: refused while unarchived Sessions use it (error gives the count). Its managed folder is kept.
- `SetDefaultAgentAccount { agent_id, account_id }`
- `SetAccountRules { agent_id, rules }`: globs checked with `globset`, `~` expanded.
- `ResolveAgentAccount { agent_id, folder: Option<String> }` → `Account { account_id }`. First matching rule wins, else the default.
- `CreateSession` and `CreateQuickSession` get `#[serde(default)] account_id: Option<String>`. With `None`, `create_session` resolves the rules against the user's `folder` (before `prepare_workspace`). A Quick Session uses the quick default.
- Account changes emit `AgentsChanged`.

## Phase 1: Agents settings restructure (UI only)

- `packages/ui/src/primitives`: `tabs.tsx` (`@radix-ui/react-tabs`), `switch.tsx` (`@radix-ui/react-switch`), `progress.tsx` (`@radix-ui/react-progress`), `table.tsx` and `breadcrumb.tsx` (shadcn markup). Export from `index.ts`, styled like `select` / `badge`.
- `app/src/settings/AgentsPanel.tsx` becomes a router: `selected: string | null` shows `AgentsOverview` or `AgentDetail`. Data and install state move to `agents/useAgentsData.ts` (list, registry, installing, errors, `act`, `install`, unverified and remove dialogs; same behavior). New prop `target?: { agentId?: string; tab?: DetailTab }` for deep links from Shell, passed through `SettingsDialog` like `instructionsScope`.
- `agents/AgentsOverview.tsx`: `UpdatesBanner` (hidden until phase 2), `Tabs` Installed / ACP Registry / Add custom, a filter `Input` using `matchesWords` (`composer/composer.ts:106`) on Installed and Registry.
- `agents/InstalledTable.tsx` replaces `InstalledList.tsx`. `Table` columns: Agent (icon, name, source badge), Accounts (count; "1" until phase 4), Version (`v1.2.0` + update `Badge`), Status (dot + label), chevron. Row click → `onOpen(id)`. Status from pure `agents/status.ts::agentStatus(agent, accounts?)`: `check_passed` / `check_failed` from `install.check` of the current version; `needs_sign_in` / `ready` from account auth (phase 4). Do not show sign-in from the conformance check (throwaway HOME). No dots on account badges (canvas feedback): only the Status column uses colored dots.
- `agents/AgentDetail.tsx`: `Breadcrumb` "Agents › Name"; header with icon, name, version, source, "Update to vX" `Button`, `DropdownMenu` with Hold/Release, Roll back to vX, Remove; `Tabs` Overview / Accounts (phase 4) / Settings (phase 3) / Versions.
- `agents/detail/OverviewTab.tsx`: description, website (registry), install method, command (Custom), sha256/unverified, Sessions using it.
- `agents/detail/VersionsTab.tsx`: current version, hold switch, previous version + rollback, last check (`checkLine`, moved into `status.ts`), skipped versions (phase 2).
- `RegistryList.tsx` and `CustomAgentForm.tsx` stay, inside the tabs. `RegistryList` takes `filter`.
- Mock: `?agents=demo` in `app/src/platform/transport.ts` (like `mockNotices`) calls new `mock.seedAgents("demo")`: `claude-acp` v1.1.0 (previous 1.0.0, check passed) and `codex-acp` v0.9.1, so the registry fixture shows one update.
- Tests: `app/src/settings/agents.test.ts` (`agentStatus`, `checkLine`, update detection, filter); `agents/AgentsPanel.test.tsx` (dom: open a row, breadcrumb, back; hold and rollback call the client).
- Preview: `?agents=demo` → Settings › Agents: table, filter, detail tabs, more menu, no console errors.

## Phase 2: Update checks and notices

Core:

- New `agent_updates.rs`, `AgentUpdater` on `Shared`: state, a `Notify` to wake it, one job at a time.
- `pub async fn run(host: Weak<Harness>)`: first check 20 s after start, then every `check_every` (none for `manual`); a prefs change wakes it; ends when `shared.closing` is set or the Harness is gone.
- `crates/harness-tauri/src/lib.rs` setup spawns it with `tauri::async_runtime::spawn`, next to `updates::spawn_checks`. Tests and `examples/smoke` do not run it; they use `CheckAgentUpdates`.
- A check: `agents.registry(true)`, serialized by a new `refresh_lock` in `Agents::entries` (fixes the `.tmp` race). For each installed registry Agent: update when `latest != current` and `newer(latest, current)` (small dotted-numeric compare in `agents.rs`; unparsable counts as different). `patch` = same major.minor. Write `checked_ms`, emit `AgentUpdatesChanged`.
- Auto-install (`patch` or `all`) runs after a check, one Agent at a time. Never held Agents, skipped versions, or `failed[agent] == latest`.
- `UpdateAgents` jobs: while any Session with that `meta.agent.id` is not Idle and `!now`, state is `Waiting { sessions }` (poll every 15 s). Then `Downloading` → `Checking` → `Updated`, or `Failed` (sets `failed[agent]`, keeps the current version, which `install()` already does). Emit `AgentsChanged` after a switch. The per-row "Update to vX" stays `InstallAgent` (runs now) and reports its states through the updater.
- Progress: `Agents::install` gets `progress: &dyn Fn(InstallStep)`. `http::Opts` gets `on_progress: Option<Arc<dyn Fn(u64, Option<u64>) + Send + Sync>>`. Binary installs give a percent; npx/uvx give `None` (indeterminate bar).
- Prune safety: `Agents.in_use: Mutex<HashMap<(String, String), usize>>`. `spawn_agent` takes a guard for (agent, version), dropped in `on_exit`. `prune` skips in-use versions; the last release of a version that is neither current nor previous removes its dir. Startup prunes as today.
- Tauri `watch_attention`: on `AgentUpdatesChanged { announce: Some(System) }`, one notification "Agent updates available" with "Name vX, Name vY", also while the app is focused.

UI:

- `app/src/settings/agents/useAgentUpdates.ts`: `getAgentUpdates` + `subscribeApp`. Exposes `updates`; `count` (not held, not skipped) for banner and nav badge; `fresh` (`count` minus `later`) for gear dot and toast; the actions. Mounted once in `Shell.tsx`, passed down.
- `platform/toast.tsx`: `Announcement` gets `actions?: NoticeAction[]` and `sticky?: boolean`. With `actions`, the card is not one click target; buttons sit in a row under the text. Shell announces once per `announce` (key `agent-updates`): "Agent updates · N" with Update all / Review / Later. Later → `DismissAgentUpdates`; Review → Settings › Agents. Only for `badge_toast` and `system`.
- `SessionHeader.tsx`: props `agentUpdates?: number`, `onOpenAgentUpdates?: () => void`; blue dot on the gear while `fresh > 0`; menu item "Agent updates · N" above "Settings…".
- `SettingsDialog.tsx`: `agentUpdates` prop, count `Badge` on the Agents NAV item.
- `UpdatesBanner.tsx`: "N updates available" with stacked buttons "Update all" (`UpdateAgents`, all ids) and "What's new". "What's new" is a `Popover` listing current → latest with the website link (the registry has no changelog field).
- Version cell states in the table: `Waiting` "Waiting for 2 sessions" + "Install now" (`UpdateAgents { now: true }`); `Downloading` `Progress`; `Checking` spinner + "Checking"; `Updated` "Updated" + "N sessions keep vOld until restart · Restart" (needs `ListAgentProcesses` from phase 3; text only before); `Failed` "Kept vOld · check failed" + "Skip this version".
- A Waiting job from "Update all" announces once: "Update waits for working sessions", action "Install now".
- Update prefs (canvas: bottom of the overview): check frequency, notify with (badge only / badge and toast / system notification), install on their own (off / patch only / all; note "held Agents never update"), skipped versions with "Unskip".
- Client (`client/app.ts`): `getAgentUpdates`, `checkAgentUpdates`, `updateAgents`, `dismissAgentUpdates`, `skipAgentVersion`, `setAgentUpdatePrefs`.
- Mock: handlers with fake timings (downloading 0 → 100 over 2 s, checking, updated). `?agents=updating` and `?agents=failed` seed those states.

Tests:

- `tests/agent_upgrades.rs` (file:// registry, fake archives): a check finds v2 over v1 and emits once with `announce`; held and skipped are excluded; "Later" silences until v3; a failing v2 gives `Failed`, keeps v1, and auto-install does not retry it; auto `patch` installs 1.2.3 → 1.2.4, not 1.3.0; `UpdateAgents` waits while a Session works (fake agent `gated <file>`), `now: true` does not; an in-use version is not pruned and is removed after the process exits.
- `agent_prefs` unit tests: defaults; a file with only `{"updates":{…}}` loads; a corrupt file is moved aside.
- vitest: `useAgentUpdates` counts; toast with `actions` (dom); SessionHeader dot and menu item; `mock/commands.test.ts` rows.
- Preview: `?agents=updating`: gear dot, menu item, nav badge, toast buttons, progress, failed row with "Skip this version", prefs.

## Phase 3: Per-Agent settings and env

Core:

- `agent_prefs.rs`: options and env storage, Keychain secrets, `layers()`. `Options.agent_secrets: Box<dyn Secrets>` (default `Keychain::new("dev.dswbx.harness.agent-env")`; tests use `MemorySecrets`).
- `agent_quirks.rs`: `catalog()` from `agent-options.json`, with a test that each entry parses and its env name is unique.
- `acp/process.rs`: the `launch()` refactor above. Update `conformance.rs`, `session/mod.rs` (`open_auth_terminal`, `auth_in_terminal`) and `terminal.rs::command` to apply `Launch.env`.
- `AgentConn.stamp: LaunchStamp`. `ListAgentProcesses` and `RestartAgentProcesses` dispatch in `host/dispatch/agents.rs`.
- Custom Agent env stays in `AgentInfo.env` (layer 4). No migration; older builds keep working.

UI:

- `agents/detail/SettingsTab.tsx`: catalog options grouped by `group` (Experimental, Model and limits, Privacy). Each row: `Switch`, number `Input` or `Select`, the env var name in mono under the label, "Default" when unset. A scope `Select` "Edit values for: All accounts / <account>" (phase 4).
- `agents/detail/EnvTable.tsx`: rows of name, value (masked when secret, lock toggle), scope (`Select`: All accounts, or one account in phase 4), delete. "Add variable". "Paste from .env" opens a `Dialog` with a `Textarea`, parsed by new `agents/dotenv.ts` (`export`, quotes, `#` comments, empty lines; bad lines listed). A row whose name is in `harness_env` shows "Overrides a Harness default". Custom Agents show `spec_env` read-only above, as "From the Agent definition". A one-line precedence note under the table.
- After a save with stale processes: "N running sessions keep the old values" + "Restart them" (`RestartAgentProcesses`); skipped (working) ones are named.
- Client: `getAgentSettings`, `setAgentOptions`, `setAgentEnv`, `listAgentProcesses`, `restartAgentProcesses`.
- Mock: in-memory handlers; demo seed gets one secret row and one stale process.

Tests:

- `crates/fake-agent`: trigger `env <A,B,…>` answers `env: A=<value|unset> B=…`.
- `tests/agents.rs`: a quirk var overridden by an env row; spec env overridden by an Agent row; a user-set `ANTHROPIC_BASE_URL` passes through while the host one is still stripped; a secret reaches the Agent and is not in argv (assert on `Launch.args`); a changed setting marks the process `stale`; `RestartAgentProcesses` restarts idle ones and skips working ones; a terminal sign-in gets the same env.
- `process.rs` unit tests for `launch()`: ordering, `unset` minus set names.
- vitest: `dotenv.test.ts`, `SettingsTab.test.tsx` (switch writes `SetAgentOptions`), env table secret flow.
- Preview: Settings tab, paste a `.env`, save, restart banner.

## Phase 4: Accounts and pickers

Core:

- `agent_prefs.rs`: accounts, default, rules, `resolve(agent, folder)`. Managed folders: `<data dir>/agent-homes/<agent>/<account>/`.
- `SessionMeta.account`, `SessionSummary.account_id`.
- `create_session` and `cmd_create_quick_session` take `account_id` (validated, or resolved).
- `spawn_agent` / `terminal_auth` pass `meta.account`. A removed account fails the start with "This Session's account was removed".
- Sub Sessions (`sub_sessions.rs:115`): same Agent inherits the parent's account; another Agent resolves rules against the child's source folder.
- Auth seen per account, written only on change, emits `AgentsChanged`: `report_auth_required` → `needs_sign_in`; `new_agent_session` success and `AuthFinished { signed_in }` → `ready`.
- Every `Command::CreateSession { .. }` literal gets `account_id: None`: `host/mod.rs:405`, `harness-tauri/src/subscriptions.rs:209`, `session/projection_tests.rs:25`, `tests/*` (grep).

UI:

- `agents/detail/AccountsTab.tsx`: account cards with name, default `Badge`, auth status, signed-in identity when known, folder ("Shared with the terminal CLI" for `Inherit`, "Managed by Harness", or the path), own values count, Sessions count, menu with Rename, Set default, Reveal folder, Remove. "Add account" form: name, folder choice New folder (Managed) / Existing folder (`client.pickFolder`, else a path `Input`). For Agents without `home_env` the folder choice is hidden, with the note "Set this account's variables in the Settings tab".
- "Sign in" creates a Quick Session on that account and opens it (`createQuickSession` + `warmUp`), so the chat shows the Agent's own sign-in card.
- Folder rules: ordered list of glob → account, up/down and delete, note "First match wins, else the default", a test field that calls `ResolveAgentAccount`.
- Installed table: Accounts column and Status dot use `ListAgentAccounts`.
- **Normal sessions (New Session composer).** `useComposerCatalog.ts` loads `listAgentAccounts`; state becomes `{ agentId, accountId, accountByHand }`. On a folder change with `!accountByHand`, call `resolveAgentAccount` (debounced 200 ms). `AgentField.tsx`: an Agent with one account is a single row "Name · Account" (just "Name" with only the implicit Default), with version and badges on the row; an Agent with 2+ accounts gets `PickItem.section = agent.name` and one row per account, the rule-picked one labeled; single rows and groups are split by a separator. Trigger shows "Name · Account". `ComposerDialog` and `useStartFromTask` pass `accountId` to `createSession`.
- **Quick sessions (overlay prompt).** `startSession.ts` `pickStart` returns `{ agent, accountId }`. Order: explicit pick, then `quick-agent.json` fixed, then last used (`harness.overlay.agent` + `harness.overlay.account`), then newest. `startQuickSession` passes `accountId`; `saveAgent` also saves the account. No versions or update badges in this menu.
- `AgentSwitch` (`contract/frontend.ts`): entries become `{ id: string; name: string; group?: string }`. `id` is an opaque choice key built by the host (`agentId` or `agentId\u0000accountId`); `current` and `onPick` use that key.
- `ConfigBar.tsx` `AgentModelMenu`: a `DropdownMenuLabel` before the first entry of each `group`. Chip shows `group ? "group · name" : name`. No Agent names in the Frontend.
- `useQuickLifecycle.ts` and `useQuickDraft.ts` build the keyed entries from `listAgentAccounts`, with the same single-row rule.
- `settings/OverlayPanel.tsx`: "Agent for quick sessions" `Select` (Last used, or each Agent · Account), outside the `inTauri()` gate (the main window's Quick group uses it too), saved via `setAppSetting("quick_agent", …)`.
- Session header: when the Session's Agent has 2+ accounts, a muted chip with the account name.

Tests:

- Old format: a `session.json` without `account` loads, resumes and launches with no home var (unit test on `Launch.env`, or the fake agent `env` trigger with a test-only registry id).
- `tests/agents.rs`: an account folder reaches the Agent; a resumed Session (stop, prompt again) gets the same account env; a rule picks the account from the source folder, not the Worktree path; Sub Session inheritance; `RemoveAgentAccount` refused while used; `AuthRequired` marks `needs_sign_in`.
- Unit test: a `Folder` equal to `default_home` is stored as `Inherit`.
- vitest: `composer.test.ts` (single rows vs groups, folder follow until picked by hand); `startSession.test.ts` (quick default order); `storageFormats.hook.test.tsx` (`overlay.agent` stays a raw id, `overlay.account` is a raw id); `ConfigBar` group labels; `overlayHooks.hook.test.tsx` and `useQuickLifecycle.hook.test.tsx` (keyed picks).
- Mock: account handlers; demo seed gives `claude-acp` Work (managed, ready) and Personal (inherit, needs sign-in) and rule `~/work/**` → Work. Fixture Sessions get `account_id: null`.
- Preview: composer listbox grouping and preselect on folder change; overlay Agent chip menu (main window Quick Session); Accounts tab and rules tester.

## Docs

- ADR 0033 "Agent accounts and settings": the precedence; `None` = inherit; the catalog in `agent_quirks.rs` as data, not ACP handling; env through process env, not argv; Keychain secrets; rules on the source folder; "Sign in" through a Quick Session. Considered: a per-account HOME (breaks other tools), env in `agents.json` (overwritten by updates).
- ADR 0007 addendum: periodic checks, auto-install modes, waiting, prune of in-use versions.
- `GLOSSARY.md`:
  - **Agent Account**: one named sign-in of an Agent with its own config folder and env; chosen when a Session is created. _Avoid_: profile, login, identity.
  - **Folder Rule**: a glob on a Session's folder that picks an Agent Account; the first match wins. _Avoid_: mapping, routing rule.
- `AGENTS.md` stripped-env line: "values the user sets for an Agent are never stripped".

## Verify (every phase)

`cargo test -p harness-core`, `bun run check:rust`, `bun run gen-ts` + `bun run check:generated`, `bun run typecheck`, `bun run lint`, `bun run test`, `bun run dead-code`. Preview on `app-alt-port` with no console errors. Real app smoke for phases 3 and 4: `SMOKE_INSTALL=1 cargo run -q -p harness-core --example smoke -- claude-acp <folder> "<prompt>"` with two accounts, and the same for `codex-acp`.

## Order

Each phase ships alone.

1. Settings restructure: primitives, router, table, detail (Overview, Versions), demo mock.
2. Update checks: core updater, prune safety, AppEvent, toast actions, gear dot, nav badge, banner, prefs, Tauri notification.
3. Per-Agent settings: `launch()` refactor (env out of argv), catalog, env table, secrets, stale processes, restart.
4. Accounts: meta field, resolution, auth seen, Accounts tab, composer and quick pickers, `AgentSwitch` groups, docs.

Phase 3 comes before 4 because accounts are a layer of the same env assembly.

## Risks

- **Claude credentials on macOS.** Claude Code keeps OAuth credentials in the Keychain. Whether two `CLAUDE_CONFIG_DIR`s keep separate sign-ins, and whether an explicit `~/.claude` equals the unset default, is unverified. Mitigation: store the default folder as `Inherit`; test two accounts before merging phase 4; record the result in `docs/explorations/`.
- **`CODEX_HOME` with codex-acp** is unverified. If not honored, Codex accounts are env-table only (`home_env` = None).
- **Version change between processes of one Session** (idle stop, restart) resumes an Agent Session made by an older version. If the Agent changed its session format, resume fails and the Thread falls back to the existing restore path.
- **Pruning** already removes in-use npx/uvx versions today. The in-use guard must also cover conformance check and terminal sign-in launches.
- **Overriding quirk env** (`CODEX_CONFIG`, `CLAUDE_CODE_ENABLE_TODO_TOOLS`) can break the task list or thinking display. The UI warns; the core allows it.
- **Downgrade.** An older build that rewrites `session.json` drops `account`; the Session then uses the inherited folder.
- **Keychain** reads at each Agent start run on the blocking pool. A locked Keychain delays the start.
- **Background auto-install** runs a conformance check (CPU, network). One job at a time, never while that Agent's Sessions work.
- **Catalog env var names** are unverified until checked against current Claude Code docs.

## Unresolved questions

1. "Later" hides nav badge too? Suggest: no, only toast and gear dot.
2. "Update all" waits for working Sessions? Suggest: yes, with "Install now". Per-row Update runs at once.
3. Account sign-in status: probe or passive? Suggest: passive (seen in Sessions) + "Sign in" via a Quick Session. A probe may leave entries in the Agent's history.
4. Remove an account Sessions use? Suggest: refuse while unarchived Sessions use it.
5. Remembered model config per account or per Agent? Suggest: per Agent, as today.
6. Env-only accounts for Agents without a known folder var? Suggest: yes, folder choice hidden.
7. Conformance checks with user env? Suggest: no, keep them clean.
8. "What's new" content? Suggest: website link per update; the registry has no changelog field.
9. Sub Sessions pick an account by name? Suggest: not now; they inherit or use the rules.
