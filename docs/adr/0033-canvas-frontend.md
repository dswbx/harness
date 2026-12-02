# Canvas Frontend: a board on React Flow with our own document

Users want a second Frontend for unstructured thinking: an infinite board where they draw and write, with one floating chat (the Main Thread) that works with the board and side chats pinned anywhere on it. The Agent must read and change the board. Background: `docs/explorations/2026-11-27-canvas-frontend.md` (obstacles, library comparison), `docs/spikes/tldraw-tauri.md` and `docs/spikes/tldraw-migrate.md` (tldraw), `docs/spikes/reactflow-canvas.md` with the code in `spikes/reactflow-canvas/` (React Flow). Plan: `docs/plans/canvas-frontend.md`.

**Decision:** a new Frontend `canvas` (`packages/frontend-canvas`, `@harness/frontend-canvas`), built on React Flow (`@xyflow/react`, MIT). React Flow only draws: viewport, drag, resize, marquee. Our own JSON document is the source of truth, as in the spike. We do not use tldraw: 4.x and later need a paid key in the shipped app, and 3.x shows a watermark we must not hide.

**The Canvas Document is a file, not Session Log content.** The board is `frontend/canvas.json` in the Session Directory, read with `FrontendRead` and written with `FrontendWrite` (with a `base_hash` check). It is not in the Session Log: the same exception as file-backed panels (ADR 0023). The log does not keep the history of the board. Replay shows the board as it is now. The document has a `version` field, and old versions must keep loading (migrations by `version`, a fixture test per version).

**Canvas tools are Frontend Tools, answered in TS.** `canvas_get`, `canvas_edit` and `canvas_view` are declared in the canvas manifest with `replies: true`. A window of the app answers them through the same document store the View uses, like `view_artifact` (ADR 0012). The Agent always gets JSON; `canvas_view` returns an image of an area only when the Agent asks for one.

**Dropped and pasted files are copied, not referenced.** The generic core command `FrontendAddFiles` (with `dir` `canvas/files`) copies each file into `frontend/canvas/files/` in the Session Directory, not the Workspace. A name clash gets a suffix; nothing is overwritten. An image (PNG, JPEG, GIF, WebP) becomes an `image` element, any other file a `file` element. `FrontendOpenFile` opens such a file in its default app (only files in a folder of `frontend/`: never a top-level document such as `canvas.json`, never the core's `tools/` or `files/`, never a link). Keeping a link to the original file (reference mode) is not in v1.

**Notes and side chats.** A `note` element's Markdown is a file in `panels/canvas/` (ADR 0023): the Agent edits it with its file tools, and the board writes the user's edits with `PanelSourceWrite` (`base_hash`, so a newer Agent edit is never overwritten). A copied note gets its own file. A Pin element is made when its first message starts the Side Thread, so every Pin has a Thread.

**Other decisions (2026-12-02):**

1. The shared code that both Frontends use moves to `@harness/frontend-kit` (`packages/frontend-kit`), only when the canvas needs it. The kit imports only `@harness/api`, `@harness/ui` and `react`. The canvas never imports `@harness/frontend-chat`, deep paths included (checked by `scripts/boundaries.ts`).
2. Images load as base64 through `FrontendReadImage` in v1. A `harness-file:` scheme comes only if that gets slow.
3. `canvas_edit` needs no user approval. Each Turn's edits are one undo step and get a receipt in the chat. The Turn is `FrontendRequest.turn_id`, set by the core, so this holds also when the board is not on screen. This is explicit policy: a replying Frontend Tool declares its `effect` (`read`, the default, or `write`); `canvas_edit` is `write`, and the Permission Policy judges a write as kind `frontend_tool`, which it allows by default (as `render_ui`): it changes only what the Frontend shows, and the user can undo it. A rule on kind `frontend_tool` can make it ask or deny.
4. v1 assumes one window per Session. The document store has one writer. A `base_hash` check on `FrontendWrite` guards against data loss: a refused write reloads, applies the local change again and writes again.
5. A `note` element is a Markdown file in `panels/` (new notes in `panels/canvas/`). The Agent edits it with its normal tools (ADR 0023).
6. Chat stays first in the app's Frontend registry, so chat still provides the shared views (shared artifacts, Tasks, Folder Diff) to the host. Quick Sessions stay on chat.

**Consequences.** The board has no history in the Session Log; undo lives in the View and is lost on reload. Everything that makes React Flow a whiteboard is our own code (about 2,000 lines in the spike). xterm mouse selection at zoom needs its own fix. v1 has no freehand drawing, no rotation, no group resize and no sync between windows.
