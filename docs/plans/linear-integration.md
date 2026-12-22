# Linear integration, v1 (read)

Design canvas: https://claude.ai/artifact/VUMa5iZmu4U6VGBbn6YMCN. ADR: `docs/adr/0045-linear-integration.md`.

Work happens in: `crates/harness-core/src/{linear/, api/, host/, mcp/, session/shared.rs, app_settings.rs}`, `crates/harness-core/prompts/harness.md`, `packages/api/src/{linear/, client/, mock/}`, `packages/frontend-kit/src/{issueRefs/, prompt/, prRefs/, markdown/}`, `packages/frontend-chat/src/{shell/, features/references/, features/tasks/}`, `packages/frontend-canvas/src/{View.tsx, view/, elements/LinkNode.tsx, agent/get.ts}`, `app/src/settings/`, `docs/`.

## Decisions

- Auth: personal API key. `LINEAR_API_KEY` env wins, else Keychain service `dev.dswbx.harness.linear` (account `api-key`). Never in JSON. Header `Authorization: <key>`, endpoint `https://api.linear.app/graphql`.
- Settings `linear.json` (app setting `Linear`): `prefixes: string[]` (empty by default), `issue_context: bool` (true), `agent_tools: bool` (true). Missing file = defaults.
- A Linear issue URL always chips. A bare key chips only when its prefix is in `prefixes`, after `PREFIX-` and a digit, at word boundaries.
- Issue context on send: an attachment `linear-issues.md` (like Window Context), capped at 4 KB.
- MCP tools `linear_get`, `linear_search` (kind `read`) are always registered; with no key or `agent_tools` off they answer "not connected or turned off".
- Empty `#` search: open issues assigned to the user. Then term search.
- New `GithubStatus` command for the Settings GitHub row.
- New kit area `@harness/frontend-kit/issueRefs`; PR code is not generalized in v1.
- Canvas: the existing `link` element renders a live issue card or chip for Linear URLs. No new element type, no version bump.

## Shared contract (Rust, `api/linear.rs`, then `bun run gen-ts`)

- `LinearSettings { prefixes, issue_context, agent_tools }` with `#[serde(default)]` and a manual `Default`.
- `LinearStateType`: `triage | backlog | unstarted | started | completed | canceled | other`.
- `LinearIssue { identifier, title, url, state: { name, type, color }, priority: u8, priority_label, assignee?, project?, team: LinearTeam { key, name }, labels: [{ name, color }], description? (whole, safety cap 20 000 chars), updated_at }`.
- `LinearIssueEntry` tagged by `status`: `found { issue } | missing | no_access`.
- `LinearStatus { connected, source?: env | keychain, workspace?: { name, url_key }, user?, teams, settings, error? }`.
- Commands: `LinearStatus { refresh }`, `LinearSetKey { key }` (validates with `viewer` first), `LinearClearKey`, `LookupIssues { keys }`, `SearchIssues { query? }`, `GithubStatus`.
- Results: `LinearStatus`, `LinearIssues`, `LinearSearch`, `GithubStatus { login? }`.
- `AppSettingKey::Linear` → `linear.json`. `AppEvent::LinearChanged` on set key, clear key and settings write.

## Streams

### A. Core (first)

- `linear/{mod,client,issues}.rs`. The client copies `github/client.rs`. `issues.rs` copies `github/refs.rs`: batched aliases `i0: issue(id: "ENG-1")`, keys checked against `^[A-Za-z][A-Za-z0-9_]{0,9}-[1-9]\d{0,8}$`, TTLs (60 s open, 24 h completed/canceled, 10 min missing), in-flight de-dup, no caching of failures, `with_fetch` for tests, `search`, `me` (10 min cache).
- `Shared.linear`, `host::Options.linear_secrets` (tests: `MemorySecrets`), `host/dispatch/linear.rs`, `mcp/linear_tools.rs`, one line in `prompts/harness.md`.
- TTL constants shared with TS in `packages/api/testdata/linear-ttl.json`.

### B. `@harness/api`

- `linear/issueGrammar.ts`, `issueRefs.ts` (`findIssueRefs`, `issueKeyOfUrl`, `isLinearUrl`; `upstreamId` calls `issueKeyOfUrl`), `issueStore.ts` (copy of `prStore.ts`), `importTask.ts` (`issueToNewTask`, `taskForIssue`; removed since), `issueContext.ts`.
- Client methods on `SessionApi` (`linearStatus`, `lookupIssues`, `searchIssues`, `linearChanged`) and `HarnessClient` (also `linearSetKey`, `linearClearKey`, `githubStatus`, `setLinearSettings`). `NewTask.props`.
- Mock handlers and made-up fixtures (workspace `harness`, teams `HAR`, `OPS`).

Status map: triage and backlog → backlog; unstarted → todo; started → in_progress (in_review if the name matches /review/i); completed → done; canceled → cancelled. Priority map: 1 urgent, 2 high, 3 medium, 4 low, 0 none.

### C1. Kit `issueRefs` plus chat

- `IssueRefNode`, `promptIssueRefs.ts` (URL transformer, auto-chip), `issueRefs.tsx` (`IssueRefProvider`, `IssueChip`, `IssuePopover`), `issueState.tsx`, `rehypeIssueRefs.ts`, issue menu on a typed `PREFIX-` (`issueMenu.tsx`; the `#` menu stays PRs only), issue context attachment in `PromptBox`.
- Chat: provider in `shell/View.tsx`, issue references in `features/references/references.ts`, `IssueChip` for Linear upstreams in task views.

### C2. Canvas

- Provider in `View.tsx`; `LinkNode` renders the issue card or chip for Linear URLs and skips the OG fetch while connected; "Import as task" in `LinkToolbar`; `canvas_get` adds `linear: { key, title, state }`.

### D. Settings and docs

- Settings section `integrations` with `IntegrationsPanel.tsx`: GitHub row, Linear card (key field, connect, test, disconnect, workspace and teams, prefixes editor with team key suggestions, two toggles).
- ADR 0045, GLOSSARY entries "Issue Chip" and "Integration".

Order: A → gen-ts → B → C1 and D in parallel → C2.

## Risks

- Linear returns "Entity not found" for private-team issues too, so `no_access` is rare. TS also marks a URL from another workspace.
- `LINEAR_API_KEY` reaches the app only when it is started from a shell. Settings says when the key comes from env and hides Disconnect.
- Markdown import re-chips only URLs. Bare keys chip by auto-chip and from the editor's JSON snapshot.

## Later (v2, v3)

- v2: pull Linear state into linked Tasks (banner first, opt-in push), post a PR link as a comment.
- v3: create an issue from a Task, agent write tools behind permission prompts, OAuth, project or cycle URLs as a Frame of cards.
