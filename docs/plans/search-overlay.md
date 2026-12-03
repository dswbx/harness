# Search Index and Command Overlay plan

Status: accepted (2026-12-03)

Design: [ADR 0036](../adr/0036-search-index-and-command-overlay.md). This plan builds v1 in full and outlines v2 and v3.

Directories: `crates/harness-core/src/search/` (new), `crates/harness-core/src/{log.rs,host/,session/,api/}`, `packages/api/src/{client,mock,contract}/`, `packages/frontend-chat/src/shell/`, `app/src/command-overlay/` (new), `app/src/shell/`.

## Context

- Writes: `SessionLog::append_unless` (`log.rs` ~1210) calls `Inner::write` (~945). `Inner::write` hands each Event to the writer thread, so the line may not be on disk yet when it returns. Message chunks are coalesced only within 50 ms. One agent message can be many `AgentMessageChunk` lines; its first chunk's `seq` is its identity (`TextAnchor`).
- Open: `SessionLog::open` (~1052) is called from `Session::open` (`session/mod.rs` ~108/117), where `Shared` is in reach. `log.checkpoint.json` has `byte_len`.
- `AppEvents` (`app_events.rs`) already carries `SessionsChanged`, `PanelSourceChanged`, `SharedArtifactChanged`, `SharedArtifactsChanged` and `TasksChanged`. The panel watcher (`workspace.rs` ~150) starts only when a panel is read, so the indexer cannot rely on it alone.
- `Harness::shutdown_once` (`host/mod.rs` ~295) stops Terminals, MCP, Apps and Sessions.
- Live buffers: `terminal.rs` `REPLAY` (512 KB) and `apps/logs.rs` (256 KB, `strip_ansi`).
- Frontend: `ViewHost` (`app/src/platform/ViewHost.tsx`) mounts `fe.View`. The `Frontend` contract (`packages/api/src/contract/frontend.ts`) has no "reveal" prop. frontend-chat has `useJump.jumpToRow` plus `flash`. The main window has no split view. `app/src/overlay/` is the Quick Overlay, so the new code gets its own folder.
- `@harness/ui` `command.tsx` exports `Command*`, but no `CommandDialog`.

## Rules

- The index is ephemeral. It is a cache, never read to decide anything except search results. Deleting `search/` or running `RebuildSearchIndex` always gives the same result as before.
- Not indexed: tool calls, agent thoughts, subagent text.
- The log writer never blocks on the index. Only `try_send`.
- No change to the Session Log format. No user input reaches FTS5 as syntax.
- Fixtures and test text are made up.
- The indexer thread stops in `Harness::shutdown` (AGENTS.md).

## 1. Core store: `crates/harness-core/src/search/`

Add `rusqlite = { version = "0.32", features = ["bundled"] }` to `crates/harness-core/Cargo.toml`.

- `mod.rs`: `SearchIndex` with `open(data_dir)`, `notifier() -> Notifier`, `query(..)`, `forget(session_id)`, `shutdown(timeout)`. Stored in `Shared` (`session/shared.rs`) as `search: SearchIndex`.
- `index.rs`: schema, open, rebuild, move-aside, write helpers.
- `extract.rs`: Event, panel file, Shared Artifact or Task to document rows. HTML tag strip (drops `script`/`style`), JSON string-value walk.
- `indexer.rs`: thread, signals, passes.
- `query.rs`: FTS5 query builder, SQL, rerank, collapse, highlights.
- `live.rs`: substring scan over Terminal and App buffers.

Schema (`<data dir>/search/index.sqlite`, WAL, `synchronous=NORMAL`):

```sql
CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);          -- schema_version = 1
CREATE TABLE sources(session_id TEXT PRIMARY KEY, byte_offset INTEGER NOT NULL,
  indexed_seq INTEGER, open_msg INTEGER, open_thread TEXT);  -- open_msg: docs.id of an unfinished chunk run
CREATE TABLE files(key TEXT PRIMARY KEY, mtime_ms INTEGER, size INTEGER); -- panel:<sid>/<name>, shared:<id>, task:<id>
CREATE TABLE docs(id INTEGER PRIMARY KEY, key TEXT UNIQUE, kind TEXT NOT NULL,
  session_id TEXT, thread_id TEXT, seq INTEGER, path TEXT, ts_ms INTEGER,
  folder TEXT, archived INTEGER NOT NULL DEFAULT 0, title TEXT, body TEXT);
CREATE INDEX docs_session ON docs(session_id, kind);
CREATE VIRTUAL TABLE docs_fts USING fts5(title, body, content='docs', content_rowid='id',
  tokenize="unicode61 remove_diacritics 2", prefix='2 3');
-- plus the three standard external-content triggers (insert, delete, update)
```

Tokenizer: `unicode61` handles all scripts and folds accents. It splits `snake_case` at `_`, so a quoted `append_unless` still matches as a phrase. No stemmer: Porter breaks code words and non-English text. `trigram` would give substring hits but makes the index about 3x larger with weak BM25. External content stores the text once and still allows `snippet()` and `highlight()`.

Open: missing file, create it. Different `schema_version`, drop all tables and recreate. Open fails or `PRAGMA quick_check` fails, rename to `index.sqlite.broken-<ts>` and rebuild. Keep at most one broken copy.

## 2. Indexer thread

- Channel: `std::sync::mpsc::sync_channel::<Signal>(1024)`. `Signal`: `Log(SessionId)`, `Panels(SessionId)`, `Meta`, `Shared(String)`, `Tasks(Vec<String>)`, `Rebuild`, `Stop`.
- `SessionLog::open` gets an optional `Notifier` (wraps the sender) from `Session::open`. `Inner::write` calls `notifier.log(&self.session_id)` (`try_send`; full channel drops the signal).
- Loop: collect signals into a set, then wait 250 ms more so the writer thread finishes the line. Up to 2 000 lines or 4 MB per transaction. Re-queue a Session that got a signal while it was processed.
- Log pass for one Session:
  1. Stat `log.jsonl`. Shorter than `byte_offset`: delete the Session's log rows, restart at 0.
  2. Read from `byte_offset` to the last `\n`. `log::upcast`, then parse. Skip bad lines and `Unknown`.
  3. Map Events to rows:
     - `TurnStarted.text`: `user_message`.
     - A run of `AgentMessageChunk` with the same thread and `parent_tool_call_id == None`: one `agent_message`, keyed by its first `seq`. A batch that ends mid-run stores the row id in `sources.open_msg`; the next batch appends to it. Any other Event ends the run.
     - `SessionInfoUpdated`: updates the `session` row.
  4. Update `sources` in the same transaction.
  5. If the newest mtime in `<session dir>/panels/` changed, rescan that folder against `files`.
- Other sources:
  - AppEvents subscription. `SessionsChanged` refreshes `session` rows (title, folder name, branch, Agent name, archived) and the `archived` column, and deletes rows of Sessions that are gone. `PanelSourceChanged` sends `Panels`. `SharedArtifact*` sends `Shared`. `TasksChanged` sends `Tasks`.
  - Session meta through `shared.host` (`Weak<Harness>`).
  - `delete_session` also calls `SearchIndex::forget(session_id)` (direct delete under the writer's lock).
- Start-up pass: Sessions newest `updated_ms` first, index the gap between `byte_offset` and checkpoint `byte_len` (or file length). Then scan `shared/` and the task store against `files`. Progress in an `AtomicU32` pair `done/total` for `IndexState`. Yields between batches.
- Rebuild: Command `RebuildSearchIndex` (result `Ok`). The indexer gets `Signal::Rebuild`, drops and recreates all tables in one transaction, resets `sources` and `files`, and runs the start-up pass again. `IndexState` shows progress. Settings (`app/src/settings/`) gets a "Rebuild search index" button with the index state; the overlay lists it under Commands.
- Shutdown: `shutdown_once` calls `shared.search.shutdown(grace)` next to `terminals.kill_everything()`. It sends `Stop` (blocking send with timeout). The thread commits or rolls back the open batch and exits; joined on `spawn_blocking`. `Session::stop_processes` needs nothing: the index is not per Session.

## 3. Query

Types (`api/command.rs`, `api/result.rs`, new `api/search.rs`):

```rust
Search { query: String, #[serde(default)] scopes: Vec<SearchScope>,
         #[serde(default)] filters: SearchFilters, limit: Option<u32> }
enum SearchScope { Sessions, Messages, Panels, SharedArtifacts, Tasks, Live }
struct SearchFilters { session_id: Option<SessionId>, folder: Option<String>,
                       current_folder: Option<String>, include_archived: bool }
CommandResult::SearchResults { hits: Vec<SearchHit>, counts: Vec<SearchCount>, index: IndexState }
struct SearchHit { kind: SearchKind, session_id: Option<SessionId>, thread_id: Option<ThreadId>,
  seq: Option<u64>, path: Option<String>, live: Option<LiveRef /* terminal_id | app_id */>,
  title: String, snippet: String, title_ranges: Vec<[u32; 2]>, snippet_ranges: Vec<[u32; 2]>,
  ts_ms: i64, r#match: SearchMatch /* Title | Body | Live */, more_in_session: u32 }
enum IndexState { Ready, Indexing { done: u32, total: u32 } }
```

Highlight ranges are UTF-16 offsets.

Dispatch: `host/mod.rs` to `host/dispatch/search.rs`, run on `spawn_blocking` with its own read-only connection (WAL lets reads run beside the writer).

Builder (`query.rs::fts_query`):

1. Split on whitespace. Keep `"..."` groups as phrases.
2. Drop control characters. Double every inner `"`, wrap each term in quotes.
3. Last term bare, no trailing space, 2 or more characters: add `*` after the closing quote (`"port"*`).
4. Join with spaces (AND).
5. Nothing left: no FTS. Return only live hits (the overlay shows its default list).

SQL and rerank:

- Candidates: `SELECT docs.*, bm25(docs_fts, 8.0, 1.0) AS r, snippet(docs_fts, 1, '\x01', '\x02', '…', 16), highlight(docs_fts, 0, '\x01', '\x02') FROM docs_fts JOIN docs ON docs.id = docs_fts.rowid WHERE docs_fts MATCH ?1 AND <kind/session/archived filters> ORDER BY r LIMIT 300`.
- Rerank in Rust: `score = -r * (1 + 0.5 / (1 + age_days / 7)) * (1.1 if folder == current_folder)`.
- Collapse to one hit per `(session_id, kind)`, `more_in_session` counted in the candidates. Cut to `limit` (default 40).
- `\x01`/`\x02` markers to ranges.
- `counts`: `SELECT kind, count(*) … GROUP BY kind` with the same MATCH.
- `live.rs`: `Terminals::search(needle, cap)` and `Apps::search(needle, cap)`. Case-insensitive substring over the ANSI-stripped buffer; snippet is the line plus 2 before and after; at most 5 hits per buffer.

## 4. TS API, mock, fixtures

- `bun run gen-ts`.
- `packages/api/src/client/search.ts` with `search(transport, q)`; `HarnessClient.search` in `client/app.ts` (not in `SessionApi`: search spans Sessions).
- `packages/api/src/mock/handlers/search.ts`: naive search over mock Sessions, Events and panel fixtures (all words, no case), snippets and ranges; `?searchIndexing` returns `Indexing` on the first call. Register in `handlers/index.ts`.
- `mock/fixtures/search.ts`: made-up Sessions about "port mapping" and a made-up Terminal `EADDRINUSE` line, so the ADR example works in preview.
- Tests: `mock/commands.test.ts` (shape), `client/client.test.ts` (wrapper).

## 5. Frontend contract: reveal

`contract/frontend.ts` gets:

- View prop `reveal?: Reveal`, `Reveal = { nonce: number; threadId?: string | null; seq?: number; panel?: string; path?: string }`.
- Optional `panels?: readonly { id: string; title: string }[]` on `Frontend` (the static registry list for `#`).

`ViewHost` passes `reveal` through. frontend-chat `shell/View.tsx` adds `useReveal(reveal)`, acting when `nonce` changes:

- Main Thread `seq`: page back (ADR 0029) until the first loaded `seq` is at or below the target, then `jumpToRow` on the row that holds it and `flash` it.
- Side Thread: open Side Chats on `threadId`, then scroll the same way.
- `panel`: open that panel id through `usePanelHost`.
- `path` under `panels/`: the slot panel whose `source` is that file, else the Files panel at that path.

frontend-canvas ignores `reveal` for now. `app/` still imports only `frontend`.

## 6. Overlay: `app/src/command-overlay/`

- `CommandOverlay.tsx`: `Dialog` with `Command` (`shouldFilter={false}`), list in `ScrollArea`, preview pane.
- `useOverlayShortcut.ts`: ⌘K in capture phase, mounted in `Shell.tsx` (main window only).
- `parseInput.ts`: `>` Commands, `@` Sessions, `#` Panels, `/` messages.
- `defaultList.ts` (no query): Sessions that need the user first, then running, then recent (`ListSessions` and live status); then this Session's Panels and recent Commands.
- `commands.ts`: New Session, Settings, All tasks, Toggle sidebar, Back/Forward. `fuzzy.ts`: subsequence score.
- `useSearch.ts`: 80 ms debounce; drops stale replies by request id; while `Indexing`, repeats every 1 s.
- `HitRow.tsx` and `preview/{MessagePreview,PanelPreview,TerminalPreview}.tsx` follow the canvas. Message preview: `readLogPage` around `seq`, 2 turns each side. Panel preview: `PanelSourceRead`. Terminal preview: the hit snippet.
- `openHit.ts` (pure): hit plus modifier to action.
  - Enter: `setSelected(session)` plus `reveal`. Shared Artifact: `openShared`. Task: `openTasks(id)`. Command: run it.
  - ⌘Enter: `openViewWindow(session)`.
  - ⌥Enter: reveal with the hit's `panel` or `path`, or Side Chats for a Side Thread hit.
- Recent Commands in `storedValue`, new key `commandOverlay.recent` in `STORAGE_KEYS`.
- Keys: ↑/↓ (cmdk), Esc closes, Tab reserved for v3 Ask (no-op in v1).

## 7. Tests

- Rust unit:
  - `query.rs`: escaping of `"`, `*`, `NEAR`, `-`, `:`, `^`; prefix rule; phrases; empty input; marker-to-range with emoji (UTF-16).
  - `extract.rs`: chunk runs split across batches, HTML strip, JSON strings, 1 MB cap.
  - `index.rs`: schema mismatch rebuilds, corrupt file moved aside, short log reindexes from zero.
- `tests/search.rs` (fake-agent):
  - After a Turn, Search finds user and agent text with the right `seq` and `thread_id`.
  - A Side Thread hit has its own thread id.
  - Archive hides hits unless `include_archived`. Delete removes them.
  - Remove `search/`, restart: index rebuilt with the same hits.
  - `RebuildSearchIndex` while indexing: ends with the same hits as a fresh index.
  - Shutdown joins the indexer within `shutdown_timeout`.
  - A full channel loses nothing after the next signal.
- `tests/golden.rs`: index every `tests/golden/*.jsonl`, compare `(kind, seq)` lists with `tests/golden/search-index.json`. Pins old logs.
- vitest: `parseInput`, `fuzzy`, `defaultList` order, `openHit` (every kind and modifier), `useSearch` stale-reply guard, `useReveal` (seq older than the loaded page pages back first), `storageFormats` for the new key.

## 8. Perf budget

- Query p95 under 30 ms, p99 under 60 ms on 50 000 docs (about 60 MB text) on an M1. Keystroke to render under 100 ms.
- Indexing at least 20 MB of log per second. The start-up pass does not delay the first window.
- Index at most 1.5x the indexed text. SQLite page cache capped at 8 MB.
- Bench: `#[ignore]` test `tests/search_perf.rs`, 50k made-up docs, p50/p95/p99 (`cargo test --release -- --ignored search_perf`). `app/src/command-overlay/fuzzy.bench.test.ts`: 2 000 Sessions plus Commands under 2 ms.

Measured (2026-12-03, release, 50k docs, 74.6 MB text, load 18 to 35): p50 6.7 ms, p95 12.7 ms, p99 16.4 ms; indexing 22.2 MB/s; index 2.0x the text. The size misses 1.5x because `docs.body` stores the text for snippets. Reaching 1.5x needs a compressed body (new crate); not done. Queries that match more than 5000 docs rank only the 5000 newest matches.

## 9. Order (PR-sized)

1. **Store, extract, query builder** (sections 1 and 3, not wired). Verifies unit tests and bench. Parallel with 4 and 5.
2. **Indexer thread and wiring** (section 2, golden test, `tests/search.rs` calling `SearchIndex::query` directly). Verifies catch-up, rebuild, shutdown. Needs 1.
3. **Search Command, live scan, gen-ts, client, mock, fixtures** (sections 3 and 4). Verifies `check:generated` and mock tests. Needs 2.
4. **Reveal contract and `useReveal`** (section 5). Testable through a dev-only button in preview. Parallel with 1 to 3.
5. **Overlay shell without search**: ⌘K, default list, `>` and `@` from `ListSessions`, `#` from `frontend.panels`. Verifies preview and vitest. Parallel with 1 to 4.
6. **Overlay search**: hits, previews, open behavior, indexing footer. Needs 3, 4, 5.
7. **Docs**: GLOSSARY (Search Index, Command Overlay), AGENTS.md layout line (`search/`) and shutdown rule, ADR status. Ships with 6.

## v2 outline: semantic search

1. Settings switch (off by default). Model download to `models/` with sha256 pin, via `fastembed`.
2. `search/embed.rs`: chunking (400 tokens with overlap, panels split by heading). Table `chunks(doc_id, ord, model_id, vec BLOB)`. A changed model id re-embeds everything.
3. Low-priority embed queue, paused while that Session's Turn runs. Progress in `IndexState`.
4. Brute-force cosine search, RRF merge with the FTS top 50, `match: Semantic`, "Smart match" toggle (`semantic: bool` on the Command).
5. Tests: RRF math, model-id change, pause while busy. Bench: 50k × 384.

## v3 outline: Ask

1. Tab switch in the overlay. Ask creates a Quick Session (ADR 0020) with a prompt built in the core: the question plus numbered, fenced hit blocks marked as untrusted data.
2. Harness MCP Primitive `search` (read-only, same query) in `mcp/`.
3. The overlay streams that Session's log and turns `[n]` into links that open hits. "Continue in Quick Session", else discard on close.
4. Tests: prompt-injection fencing, citation parsing, discard on close.

## Verify

- `bun run check:rust`, `bun run check:generated`, `bun run typecheck`, `bun run test`.
- Preview (`app-alt-port`): ⌘K, type `port`. Title hit, message hit and Terminal hit show. Enter opens the Session at the message with an outline.
- Real app: index a large data dir. Delete `search/` while the app is closed, confirm "Indexing…" then results. Quit while indexing, confirm exit within the shutdown timeout.

## Unresolved questions

- Second `trigram` table for substring hits in code-like text? Suggestion: not in v1. Measure misses first.
- Signal timing: `Inner::write` runs before the line is on disk. Suggestion: keep the 250 ms wait; if tests flake, signal from the writer thread.
- Ship v1 as one PR or the 7 steps? Suggestion: steps 1+2, 3, 4+5, 6+7 (four PRs).
