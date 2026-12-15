# Linear integration

Status: accepted (2026-12-10). Plan: `docs/plans/linear-integration.md`.

Users plan work in Linear. Today a Linear issue in a prompt is plain text. The Agent cannot read it, and the user cannot see its state. The Harness already does this for GitHub pull requests (refs, chips, popovers). This ADR adds the same for Linear issues, read only.

**Decision:** an Integration with Linear, read only, with the user's own personal API key.

**The key.** The user makes a personal API key in Linear and pastes it in Settings › Integrations. The core checks it with Linear (`viewer`) first. Then it stores it in the Keychain (service `dev.dswbx.harness.linear`, account `api-key`). The key is never in a JSON file. `LINEAR_API_KEY` in the environment wins over the Keychain. Then Settings shows the source, hides Disconnect and says how to change the key. The app sees the variable only when a shell starts it. A rejected key fails with `auth_required` and is not stored.

**The core module.** `crates/harness-core/src/linear/` mirrors `github/`. The client calls the GraphQL endpoint `https://api.linear.app/graphql` with the header `Authorization: <key>`. `issues.rs` reads issues by key in one batched query (aliases `i0: issue(id: "HAR-1")`), after it checks each key against a strict pattern. Answers are cached in memory for all Sessions: 60 seconds for an open issue, 24 hours for a completed or canceled one, 10 minutes for a missing one. Failures are not cached. Two lookups of the same key at the same time share one request. The TTL constants are shared with TypeScript in `packages/api/testdata/linear-ttl.json`, and a test checks both sides. The user, workspace and teams are cached for 10 minutes (`LinearStatus`). `connected` means a key is set and Linear has not rejected it. When Linear cannot be reached (no network, a timeout), the status stays connected with `error` set and may have no workspace or teams. Frontends then read the status again after 10 seconds, doubling to 2 minutes, and Settings says it can't reach Linear. Issue lookups back off on their own. A description is kept whole up to a safety cap of 20 000 characters; cards show its first lines. Each issue also has its relations: the parent, sub-issues, the issues it blocks and the issues that block it (`parent`, `children`, `blocks`, `blocked_by`), at most 20 of each (a Linear query costs at most 10 000 points and a lookup batches up to 25 issues), as key, URL and title. Other relation types (related, duplicate, similar) are not read. Search uses the same fields, so its results fill the cache like lookups. The new fields have serde defaults and are optional in TypeScript, so an issue without them still loads. Commands: `LinearStatus`, `LinearSetKey`, `LinearClearKey`, `LookupIssues`, `SearchIssues`, and `GithubStatus` for the GitHub row in Settings. Setting or clearing the key, or writing the settings, sends `LinearChanged`. Frontends then read again and drop cached issues.

**Settings.** `linear.json` (app setting `Linear`) holds `prefixes` (empty by default), `issue_context` (true) and `agent_tools` (true). A missing file means these defaults. A new key in the file is read with a default, so older files load.

**What chips.** A Linear issue URL always becomes an Issue Chip, with its `?query` or `#fragment` (trailing punctuation stays text, as for link chips). A bare key such as `HAR-12` chips only when its prefix is in `prefixes`. It must have `PREFIX-` and a digit, at word boundaries. So `GPT-4` or `UTF-8` never trigger a lookup unless the user lists that prefix. The Settings editor suggests the team keys of the workspace. One grammar in `@harness/api` (`linear/issueGrammar.ts`, `issueRefs.ts`) serves the prompt, the chat and the canvas. The `#` menu lists pull requests only. The issue menu opens when the user types a listed prefix and a dash at a word boundary (`HAR-`, upper case). The text after the dash picks the rows: nothing shows the team's issues (assigned to the user first, then a search for the prefix); digits show the keys that start with them, plus a lookup of the exact key; other text is a search. Only issues of that team show. A pick replaces the typed `PREFIX-…` with an Issue Chip.

**Issue context.** When a prompt has an Issue Chip and `issue_context` is on, the turn gets an attachment `linear-issues.md` with each issue's key, title, state and a short description (at most 600 characters). It is cut at 4 KB. It works like Window Context.

**The canvas.** The existing `link` element (ADR 0036) shows a live issue card or chip for a Linear URL. It skips the Open Graph fetch while Linear is connected. There is no new element type and no version bump. `canvas_get` gives a Linear link its `key`, `title` and `state`.

**Relations on the canvas.** Lines between Linear links are drawn from the cached issues, not saved in the board (as Dependency Lines, ADR 0041): parent to sub-issue (solid blue), and blocker to blocked (solid, the look of a task `blocks` line). `linearEdges` (`board/linearLinks.ts`, pure) reads both sides of each relation and draws each line once, only when both issues have a link. An issue with two links gets its lines at the first one. The lines show behind the board option Task links, also in subcanvases and to collapsed frames. They are read only: no click, no toolbar, no delete. They change when the issue cache changes; the board never looks issues up for them. `canvas_get` gives `linearLinks: [{ from, to, kind }]` (element ids, kind `sub_issue` or `blocks`) between the returned links.

**"+N not on board".** A Linear link (card or chip) whose issue is cached shows "+N not on board" when its parent, blockers or sub-issues have no Linear link on the board. The issues it blocks do not count (as task cards: only what it waits on, and the hierarchy). The hover text lists them. A click adds them as issue cards in one undo step: parent and blockers in a column left of the link, sub-issues right of it. The new links are selected and shown, and load as a pasted link does.

**No import as task.** An earlier build had "Import as task" on the link toolbar and in the issue popover, and "Show task". They are removed: a Linear issue stays a link. Tasks that an older build imported keep their issue URL as upstream and show it as before.

**Agent tools.** The MCP tools `linear_get` (keys or URLs, up to 25) and `linear_search` (kind `read`) are always listed. This keeps the tool list the same for every Session. `linear_get` gives the whole description; `linear_search` cuts each one to 300 characters to keep the answer short. Without a key, or with `agent_tools` off, they answer "Linear is not connected or turned off" and point to Settings › Integrations.

**No stored format changes.** Chips and cards are made from text and URLs. No Session Log, panel file or canvas file gets a new field. An older build shows the same data as plain text or as a link.

**Alternatives rejected.**
- OAuth now: it needs an app registration, a redirect and a token refresh. A personal key does the read job today. OAuth can replace the key source later.
- Linear's hosted MCP server: it needs OAuth, it gives the Agent only, and it gives the chat and canvas no data for chips and cards. Our own tools share the cache with the UI.
- Chip every `TEAM-123` pattern: it hits false matches (`GPT-4`, `UTF-8`, `SHA-256`) and spends a lookup on each.
- A new canvas element type: a Linear URL already is a link. A new type would need a version bump and a second place for the same data.

**Consequences.**
- The key is a user secret with the access of the user. Read only use limits the risk, but a key can also write. The Harness never calls a write mutation.
- Linear answers "Entity not found" for private teams too, so `no_access` is rare and a URL from another workspace shows as missing.
- Bare keys depend on the user's prefix list. A new user sees chips for URLs first.
- Each chip costs a request at most once per TTL, batched.

**Not in v1.** Sync of Linear state into Tasks. Relation lines in `canvas_view`. Writes of any kind (comments, state changes, new issues). OAuth. Project and cycle URLs as a Frame of cards. See the plan for v2 and v3.
