# Search: a rebuildable index in the core and a ⌘K overlay

With many Sessions open, finding "the one where we talked about app ports" takes too long. Today the only search is the sidebar filter (`sessionMatches`): title, folder and branch, no message text. Panels, Shared Artifacts and Tasks have no search across Sessions.

**Decision:** the core keeps a **Search Index**: a cache it builds from the Session Logs and the files beside them, never a second source of truth. A **⌘K overlay** in the main window queries it and also jumps to Sessions, Panels and Commands. Search comes in three phases. v1 is full text. v2 adds semantic search (by meaning, not exact words). v3 adds Ask (a model answers from the hits). Each phase keeps the earlier ones working and needs no format change in the Session Log.

Example: the user presses ⌘K and types `port`. The overlay shows the Session "Agent apps port mapping" (title hit), a message in another Session ("…binds to port 8787…"), and a Terminal line with `EADDRINUSE :::5173`. The preview shows the message with two turns before and after. Enter opens that Session and scrolls to the message.

## v1: full text

**Store.** One SQLite database with FTS5 (full-text tables with BM25 ranking, snippets and prefix search) at `<data dir>/search/index.sqlite`, through `rusqlite` (bundled). This is the "rebuildable catalog" ADR 0010 allowed, used only for search. Rules:

- The Session Log stays the truth (ADR 0003). Deleting the `search/` folder is always safe: the next start rebuilds it.
- A `schema_version` row. A different version (newer or older build) drops and rebuilds the index. No migrations.
- If the database cannot open or is corrupt, it is moved aside and rebuilt. Search shows "Indexing…" meanwhile. Nothing else in the app depends on it.
- **Rebuild on demand.** A Command `RebuildSearchIndex` drops every table and reindexes all sources in the background. Settings has a "Rebuild search index" button, and the overlay has the same Command. Search keeps working on the partial index while the rebuild runs.
- The index is never part of a Session export, an archive or a backup format. It is ephemeral.
- Tantivy was the other option. It has no vector support, so v2 would need a second store. SQLite gives both in one file.

**What is indexed** (one row per document, keyed by source):

| Kind              | Source                                                                               | Text                                                                             |
| ----------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `session`         | `session.json`, workspace meta                                                       | title, folder name, branch, Agent name                                           |
| `user_message`    | `TurnStarted`                                                                        | `text` (not attachments)                                                         |
| `agent_message`   | a run of `AgentMessageChunk` Events of one thread (keyed by the first chunk's `seq`) | text                                                                             |
| `panel`           | files in `<session dir>/panels/` (ADR 0023)                                          | `.md` text, `.html` with tags stripped, `.json` string values; max 1 MB per file |
| `shared_artifact` | `<data dir>/shared/<id>/` (ADR 0024)                                                 | title and content                                                                |
| `task`            | the task store (ADR 0028)                                                            | title and body                                                                   |

Each row carries `session_id`, `thread_id` (main or Side Thread), `seq` (for log rows), `ts_ms`, `folder` and `archived`, so hits can be filtered and opened at the right place. Agent thoughts, subagent text and tool calls are not indexed (noise). Archived Sessions are indexed and hidden unless the filter asks for them.

**Not indexed, scanned live.** Terminal output is not in the Session Log (ADR 0017) and is lost on quit, so it is not indexed. The query also scans the in-memory replay buffers of open Terminals (512 KB each, ANSI stripped) and App logs (ADR 0035) with a plain substring match. These hits are marked live and vanish when the shell or App ends.

**How it stays current.** The index tails the log files; it does not hook into the hot path.

- A table `sources(session_id, byte_offset, indexed_seq)` holds how far each `log.jsonl` was read. Logs are append-only, so the indexer reads from `byte_offset` to the last complete line, runs `log::upcast` and parses each line, and writes rows in one transaction per batch.
- `Inner::write` (`log.rs`) sends `(session_id)` to one indexer thread. The line may not be on disk yet, so the indexer waits 250 ms after the last signal before it reads. It sends the signal through a bounded channel with `try_send`. A full channel drops the signal; the next signal or the start-up pass catches up from `byte_offset`. The writer never waits for the index.
- At start the indexer checks each Session's `log.checkpoint.json` `byte_len` against its `byte_offset` and indexes the gap in the background, newest Sessions first. A log shorter than `byte_offset` (replaced or restored) is reindexed from zero.
- Panel and Shared Artifact files: on `PanelEdited` / `PanelDeleted` and the existing panel watcher. Session meta: on `SessionInfoUpdated` and archive changes. Delete removes all rows of the Session.
- Lines that do not parse are skipped (ADR 0021); `EventKind::Unknown` is skipped.

**Query.** A new Command `Search { query, scopes, filters, limit }` returns `SearchResults { hits, counts, index }`.

- The core turns the user's text into an FTS5 query. User input is never passed as FTS5 syntax: each word is quoted, the last word gets a prefix match (`port*`), and `"quoted phrases"` stay phrases. All words must match.
- Rank: BM25 with column weights (title higher than body), plus a recency boost, plus a small boost for the current folder.
- Collapse: at most one hit per Session per kind, with `more_in_session: n`. Expanding a Session is the same Command with a `session_id` filter.
- A hit has `kind`, `session_id`, `thread_id`, `seq` or `path`, `title`, `snippet` and highlight ranges as UTF-16 offsets, so TypeScript can slice them directly (never HTML), `ts_ms` and `match: title | body | live`.
- `index` reports `ready` or `{ indexing: done, total }`.
- Session status, panel chips and unread state are not in the index. The overlay takes them from `ListSessions` and the live state the app already has.

**Preview needs no new Command.** A message preview reads a log page around `seq` (`read_log_page`, ADR 0029). A Panel preview reads the panel file. A Terminal preview uses the replay buffer.

**Overlay** (Frontend, `app/`). ⌘K opens it in the main window, on top of any Frontend. It uses the `Command` primitive (`cmdk`) from `@harness/ui`.

- No query: Sessions that need the user first (permission or question), then running, then recent. Then this Session's Panels and recent Commands.
- Prefixes pick a scope: `>` Commands, `@` Sessions, `#` Panels, `/` messages.
- Commands and Panel names are matched in the Frontend (fuzzy, from the panel registry and a command list). They are not in the index.
- Enter opens the hit, ⌘Enter opens it in its own View window (the main window has no split yet), ⌥Enter opens the Panel the hit is in. Opening a message scrolls to `seq` and outlines it.
- The design is in the "Command Overlay Search" canvas: row layout, row states, and one preview per kind.

The Quick Overlay window (ADR 0022) does not get search in v1.

## v2: semantic search

Turned on in Settings (off by default) because it downloads a model and uses CPU.

- **Model:** a small local embedding model (for example `multilingual-e5-small` or `bge-small`, about 120 MB) through `fastembed` (ONNX). It is downloaded to `<data dir>/models/` with a pinned sha256, like the toolchain pins (ADR 0007). No text leaves the machine.
- **Chunks:** one per user message and per agent message, split at about 400 tokens with overlap; Panel and Shared Artifact text split by heading. A chunk points to the same document rows as v1.
- **Vectors:** in the same database, a table of `f32` blobs per chunk, with the model id. A different model id re-embeds everything. Search compares the query vector with all chunk vectors (brute force). 50 000 chunks × 384 dimensions is about 75 MB and some milliseconds. An ANN index (approximate nearest neighbour, for example `sqlite-vec`) comes only if this is too slow.
- **Work:** a background queue with low priority, in batches, paused while an Agent Turn runs in the Session being embedded. Progress shows in the overlay footer.
- **Merge:** the full-text top 50 and the vector top 50 are merged with Reciprocal Rank Fusion (each list adds `1 / (60 + rank)`). Hits that only the vector search found get `match: semantic`. The "Smart match" toggle in the overlay turns this on and off per query.

## v3: Ask

Tab in the overlay switches from Search to Ask. A model answers the question from the top hits and cites them.

- The Harness does not call model APIs itself. Ask starts a **Quick Session** (ADR 0020) with the user's default Agent. Its first prompt holds the question and the top hits (v2 hybrid search, or v1 if v2 is off), each with a number and its source. The overlay streams the answer from that Session's log and turns `[n]` into links to the sources.
- Hit text from old Sessions is untrusted data. It goes into the prompt inside fenced, delimited blocks, with an instruction to treat it as data.
- A Harness MCP Primitive `search` (same query as the Command, read-only, no permission prompt) lets the Agent search more when the first hits are not enough. Every Agent can use it, not only Ask.
- "Continue in Quick Session" keeps the Session. Otherwise it is discarded when the overlay closes, like other discardable Quick Sessions.

## Consequences

- First use of SQLite in the core (`rusqlite`, bundled), which adds build time and binary size.
- The index can lag a little behind the log. A hit may point to text the user just edited in a Panel. The preview always reads the real source, so it shows the current text.
- The index holds the same text as the logs, in one more file in the data dir. Deleting a Session deletes its rows. Export and archive of a Session do not include index rows (they are rebuilt).
- Terminal and App output is searchable only while it is in memory.
- v2 adds a model download and background CPU use; it stays opt-in.
