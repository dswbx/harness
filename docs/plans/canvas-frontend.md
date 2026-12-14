# Canvas Frontend plan

## Context

A second Frontend: an infinite canvas for unstructured thinking. The user draws and writes on the board. One floating master chat (the Main Thread) works with the board. Side chats start anywhere on it. The agent reads and changes the board.

Background:
- [explorations/2026-11-27-canvas-frontend.md](../explorations/2026-11-27-canvas-frontend.md): obstacles and the library comparison.
- [spikes/tldraw-tauri.md](../spikes/tldraw-tauri.md) and [spikes/tldraw-migrate.md](../spikes/tldraw-migrate.md): tldraw.
- The React Flow spike: `spikes/reactflow-canvas/` and `docs/spikes/reactflow-canvas.md` on branch `dswbx/reactflow-canvas-spike-cfb59d`.
- The design canvas (artboards and decisions): https://claude.ai/artifact/N3g7F6XACj1jZrnDyVLyWL

Work happens in these folders:
- `packages/frontend-canvas/` (new)
- `packages/frontend-kit/` (new, shared with chat)
- `packages/frontend-chat/`
- `packages/api/`
- `crates/harness-core/`
- `app/`
- `scripts/`
- `docs/`

## Rules (agreed in design)

- **Base:** React Flow (`@xyflow/react`, MIT). React Flow only draws. Our own JSON document is the source of truth, as in the spike.
- **Master chat:** floats at the bottom left. It can be minimized, resized, and snapped to bottom left, bottom center or right. Size, spot and minimized state are saved per Session. It stays in screen space and does not pan or zoom with the board.
- **Selection:** the current selection goes with each message as a removable chip in the prompt (like `PromptContext` in the Quick overlay).
- **Side chat:** ⌘ + double-click starts one.
  - On an element, the pin sticks to that element and moves with it. On empty canvas, it pins to the point. The side chat tool (C) pins it to an area (drag) or a point or element (click).
  - The Context Seed is Fresh by default. Fork is an option.
  - "Nearby" means: the pinned element or area, elements within about 600 canvas px, and anything an arrow connects to them.
- **A chat is an element.** Side chat pins live in the document like shapes do.
- **Finder:** an icon at the bottom right, next to the zoom controls, opens a floating panel.
  - Filters: All (default), Chats, Elements.
  - Sorted by created time, newest first.
  - v1 search covers shape and text content only: labels, text boxes, arrow labels.
  - The Main Thread is not in the list.
- **Agent:** always gets JSON. A `canvas_view` tool returns an image of an area when the agent asks for one. Each Turn's edits become one undo step plus a receipt in the chat. Edited elements get a violet outline for a few seconds.
- **Drop and paste:**
  - Every dropped or pasted file is copied into the Session Directory.
  - Images become a dedicated `image` element. It keeps room for crop data later.
  - Other files become a `file` element: an icon, the name and the size. File previews come later.
  - Reference mode (keep a link to the original file, for example with a modifier key) is not in v1.
- **Out of v1:** freehand drawing, multi-window sync, rotation, group resize, and searching artifacts, chats or terminal output.

## 1. ADR and glossary

- `docs/adr/0033-canvas-frontend.md`. It records:
  - React Flow with our own document format.
  - The canvas document is a file in `frontend/`. It is not in the Session Log, the same exception as ADR 0023.
  - The canvas tools are Frontend Tools, answered in TS.
  - Dropped files are copied, not referenced.
- `GLOSSARY.md`: add these terms.
  - **Canvas Document:** the board's JSON file.
  - **Element:** one item on the board (shape, text, arrow, note, terminal, image, file or pin).
  - **Pin:** a side chat's place on the board.
  - **Master Chat:** the floating Main Thread chat.
  - **Finder:** the floating panel that lists and searches elements.
  - Each term gets its "Avoid" list, like the other glossary entries.

## 2. Package and registration

- `packages/frontend-canvas/`: `manifest.json` (id `canvas`), `instructions.md`, `src/index.ts` exporting `frontend: Frontend`.
- `app/src/platform/registry.ts`: add canvas after chat. Chat stays first, so chat still lends SharedView, TasksView, FolderDiff, Gallery and MarkdownEditor to the host.
- `crates/harness-core/src/host/boot.rs`: `include_str!` the canvas manifest, and update the test at line 58.
- `scripts/gen-manifests.ts`: read tools from `src/tools.ts` when it exists. Keep `src/features/renderUi/tools.ts` for chat.
- `scripts/boundaries.ts` / `check-boundaries.ts`:
  - The canvas may import `@harness/frontend-kit`, `@harness/api`, `@harness/ui`, `react` and its declared dependencies.
  - It must never import `@harness/frontend-chat`, including deep paths. Add a check for deep imports.
- `app/src/composer/FrontendField.tsx`: icon and text for canvas.
- Quick Sessions stay on chat.

## 3. Shared kit (move code only when the canvas needs it)

- New `packages/frontend-kit/` (`@harness/frontend-kit`). It imports only `@harness/api`, `@harness/ui` and `react`. Both Frontends depend on it.
- Move from `frontend-chat`, in this order. Each move is its own PR, and chat must behave the same after it.
  1. `features/markdown`, `lib/` helpers (`textQuote`, `lru`, `imageCache`, `time`).
  2. `state/` reducer and slices: split out the Main Thread layout assumptions (`slices/session.ts` `adoptMainThread`), so a View can fold one Thread's Items.
  3. `features/conversation` + `features/toolDisplay`: one Thread transcript component, with no dock or shell assumptions.
  4. `features/prompt`: remove the `ChatState` import from `PromptBox.tsx`. Pass in what it needs. Keep attachments, the context chip and the Agent/model menu.
  5. `features/terminal`: a terminal body that works without a panel.
- Chat keeps `shell/`, the dock, `features/sideChats` tabs, `features/inlineThreads` and `features/renderUi`.
- Tests move with the code. `bun run typecheck`, `bun run test` and `bun run dead-code` must pass after each move.
- Built (step 4, moves 1 to 4; terminal waits for step 9):
  - One entry per area (changed later; first one root entry, `src/index.ts`): Frontends import `@harness/frontend-kit/<area>` (`src/<area>/index.ts`, e.g. `/prompt`, `/markdown`, `/state`), kit files import each other by relative path. The kit never imports a `@harness/frontend-*` package (`kitViolation` in `scripts/boundaries.ts`).
  - Moved with the code above: file and PR refs (`files/`, `prRefs/`), artifact export (`artifacts/`: Capture, ExportMenu, toPng, table and Mermaid formats), the diff viewer and its comment widgets (`changes/`, `review/`), permission and auth cards (`interaction/`), the plan note (`plan/`), task status and priority menus (`tasks/`), and the `Open*` contexts (`lib/`). Storage keys keep their `harness.chat.*` names.
  - `state/threads.ts`: the Main Thread layout (`adoptMainThread`, `threadCtx`) and `threadState(state, threadId)`, which selects one Thread's state.
  - Transcript: `Transcript` (one Thread, rows computed), `TranscriptList` (rows given), `Row`, `useThreadRows(items, inline)`. `TranscriptSlots` adds Frontend parts: `frontendTool` (chat: `render_ui`) and `AnchoredText` (chat: Inline Thread anchors). `inline` hides rows and gives Frontend Tool views.
  - `PromptBox` takes `PromptThreadState` (the fields it reads), not `ChatState`. `MarkdownEditor` comes from the kit; chat still lends it to the host.
  - Stayed in chat: the `render_ui` split (`renderUiOf`) and chat's wiring (`features/conversation/MessageList.tsx`: `useRows`, `useChatSlots`), `uiFormats`, `collectArtifacts`, SelectionComment, PlanPanel, DiffPanel, the tasks feature. The reducer tests (golden, equivalence, freeze, bench) and the row and stream benches also stayed: they fold through chat's reducer, which adds chat's `render_ui` decoder, and the kit must not import chat. The golden snapshot did not change.
- Built (step 9, move 5):
  - Kit `terminal/`: `TerminalView` (one Terminal tab's xterm, no panel; lazy, so xterm.js stays out of the main chunk), `TerminalApi`, `TerminalHandle` (now with `blur`), and the Option-is-Meta setting. The xterm packages moved to the kit's `package.json`.
  - Chat keeps `TerminalPanel` (tabs, header, restart) on top of it. `onShortcut` (Cmd+T, Cmd+W, Cmd+1..9) is optional: without it, xterm gets those keys.
  - For the canvas: `scale` (draw at `fontSize × scale` in a box scaled by `1 / scale`) and `autoFocus` (default true, as chat needs).

## 4. Canvas Document

- File: `frontend/canvas.json` in the Session Directory.
  - Read with `FrontendRead`. Write with `FrontendWrite`.
  - Add a `base_hash` conflict check to `FrontendWrite`, like `WriteNote` (`command.rs`). A write refused with `conflict` reloads, applies the local change again, and writes again.
- Format v1, built from the spike's `doc.ts`:
  - Top level: `{ version: 1, elements: [...] }`. Array order is z-order.
  - Every element has `id`, `type`, `x`, `y`, `w`, `h`, `style`, `createdAt` and `createdBy` (`"user"` or a Thread id).
  - Element types:
    - `rect`, `ellipse`: `label`. Later, optional: `align`, `valign` (label place) and `icon`, `iconAt`, `iconPlace`, `iconShape`, `iconFill` (see `canvas-design-tools.md`, section 4b).
    - `text`: `text`, `fontSize`, `weight`, `align`. Auto height.
    - `arrow`: `from` and `to`, each `{ element: id }` or `{ x, y }`. Plus `bend`, `heads`, `label`.
    - `note`: a markdown artifact. `path` relative to `panels/` (see 8).
    - `terminal`: `terminalId`.
    - `image`: `path`, `naturalW`, `naturalH`, `crop: null` (reserved).
    - `file`: `path`, `name`, `size`, `mime`.
    - `pin`: `threadId`, `anchor` (`{ element: id }`, `{ x, y }` or `{ area: { x, y, w, h } }`), `title`.
  - `measured: { w, h }`: the View writes back sizes it measures, so the agent knows real text heights.
- Module `src/doc/`:
  - schema (jsonv-ts)
  - `parse()` with migrations by `version`
  - `ops.ts`: create, update, move, connect, delete, reorder. The View and the agent use the same ops.
  - `undo.ts`: a stack of inverse ops, not full snapshots.
- `CanvasStore`, one per Session in a webview: holds the document in memory, writes with a debounce (about 300 ms), and reloads when the file changes outside the store. Both the View and the `Request` component use it.
- File changes: add `AppEvent::FrontendFileChanged { session_id, path }`, using the generic `panels.rs` watcher on `frontend/canvas.json`. It is live only and not logged. Today the watcher is wired only to `panels/`.
- Old data must keep loading, because the app is published. Add a fixture test for the v1 format now, and one for each later version.
- Built (step 2):
  - `FrontendReadFile { session_id, path }` returns `FrontendFile { content, hash }` (`content` null and `hash` `""` when the file is missing). The first call starts the `frontend/` watch. `FrontendRead` is unchanged.
  - `FrontendWrite` has an optional `base_hash` (`""` means the file must not exist) and returns `FrontendHash { hash }`.
  - Changed after review: `FrontendReadFile` and the old `FrontendRead` (text only, no Frontend used it) are one command now, `FrontendRead`, which returns `FrontendFile`. `FrontendHash` is `FileHash` (also the result of `PanelSourceWrite`).
  - `FrontendFileChanged` also fires for the app's own writes. `CanvasStore` re-reads and skips the event when the hash is the one it wrote or read.
  - The watch stops in `stop_processes` and when the Session files are removed.
  - Changed after review: the View and each `Request` `retain` the store. Without users for 1 s it sleeps: it writes what is unwritten and stops listening (board and notes) but keeps its undo history and Agent groups; the next use reads the file again, which also starts the core's watch again after an archive. Archive stops the core's `frontend/` watch; unarchive starts it again when one was running (`Session::frontend_rewatch`), so a board that stays on screen hears later changes. A change made while archived loads with the next change or write (conflict, then reload). The webview keeps at most 8 idle stores. Three write conflicts in a row (or another write error) set `saveFailed`: the board shows it with "Try again", and the next change tries again. Note writes of one file run one at a time.
  - A file that does not parse, or that a newer version wrote, is never overwritten. The View shows the error. "Keep a copy and start over" (`CanvasStore.recover`) first copies it to `frontend/canvas.broken-<ms>.json`, then writes the document in memory.

## 5. Canvas View (port the spike)

- `src/view/`: React Flow setup, the mapping from the document to nodes and edges (spike `flow.ts`), and tools and gestures (spike `Canvas.tsx`).
- `src/elements/`: rect, ellipse, text (`EditableText`), arrow (`geometry.ts`, `ArrowEdge.tsx`), note, terminal, image, file and pin.
- Interact mode for heavy elements (note, terminal): double-click to enter, Escape (⌘Escape in a terminal) or a click outside to leave. While active, use `nodrag nowheel nopan`. While inactive, a cover layer blocks input.
- UI from `@harness/ui`:
  - toolbar
  - style panel
  - zoom bar
  - `ContextMenu` on elements: bring to front or back, duplicate, delete, ask Main Thread, side chat here
  - tooltips
- Shortcuts as in the spike. Use `storedValue` for per-Session view state (camera, Finder open, filter). Never use `localStorage` directly.
- Terminal at zoom: fix mouse selection. Render xterm at `fontSize × zoom` inside a wrapper scaled by `1/zoom`, and refit when the zoom stops.
- Leave room for a selection toolbar above the selection, with "Ask Main Thread" and "Side chat".
- Built (step 3):
  - `src/view/`: `BoardView` (React Flow setup and composition; after review split into `useBoardGestures`, `useBoardKeys` (keys and clipboard events, one effect: they share the paste fallback timer), `useBoardDrop`, `useBoardCamera`, `BoardOverlays`, `onBoardContextMenu` in `ElementMenu.tsx`, and `board/flowChanges.ts`), `board.ts` (`Board`: every change goes through `CanvasStore.apply` as ops; one undo key per gesture or edit), `flow.ts` (document to nodes and edges, node reuse), `keys.ts` (shortcuts, no shortcut while typing), `clipboard.ts`, `camera.ts`, toolbar, style panel, zoom bar, element menu (`menu.ts`: a list of entries, so later steps add "Ask Main Thread" and "Side chat here").
  - `src/elements/`: rect, ellipse, text, arrow (`geometry.ts` from the spike). Note, terminal, image, file and pin show a placeholder box until their steps.
  - Changed after review (folders without cycles, `canvasLayerViolation` in `scripts/boundaries.ts`; lowest first, a folder imports only lower ones): `doc/` (the document and pure helpers over it: also `changes.ts` with `receiptLabel`, `selection.ts`, `geometry.ts`, `look.ts`, `make.ts`, `files.ts`, `pin.ts`; imports nothing else in the package) → `notes.ts`, `tools.ts` → `store.ts` → `board/` (state every board part uses: `board.ts`, `uiState.ts`, `clipboard.ts`, `camera.ts`, `flow.ts`, `keys.ts`, `chrome.ts`) → `elements/` (element views) → `agent/` → `chat/` → `side/`, `finder/` → `view/` (`BoardView`, panels, `Chats.tsx`).
  - A text with `w` 0 has auto width. The View writes `measured` and arrow bounds (`x`, `y`, `w`, `h`) back, not as undo steps.
  - Camera per Session: storage key `harness.canvas.view.{session}`.
  - Copy and paste: JSON text `{ "harness-canvas": 1, elements }` on the clipboard. Pins are not copied.
  - The browser mock has a canvas Session, "Trip board" (`mock-canvas`). The mock keeps files in memory: a page reload resets the board.
- Built (step 9, note and terminal):
  - Interact mode is the board's edit mode (`ui.editing`) for `note` and `terminal`: double-click or Enter enters, Escape (also Cmd+Enter) or a press outside leaves. While active, the content has `nodrag nowheel nopan` and the node does not drag; while not, a cover layer takes the pointer. In a terminal, ⌘Escape (Ctrl+Escape off mac) leaves interact mode and plain Escape goes to the shell (`shortcutFor(e, "terminal")`); the terminal header shows the hint.
  - Toolbar: Note (M) and Terminal (K) after the tools. Each puts one in the middle of the view.
  - `note` (`elements/NoteNode.tsx`): the prompt box's card. Outside interact mode, the kit's `Markdown` (raw HTML sanitized, as for panels); inside, the kit's `MarkdownEditor` in a `ScrollArea`, with the caret at the end.
  - `notes.ts` (`NoteFiles`, one per `CanvasStore`): reads with `PanelSourceRead`, writes the user's edits 300 ms after the last change with the new core command `PanelSourceWrite` (`base_hash` as for `FrontendWrite`; `""`: the file must not exist), and reads again on `PanelSourceChanged`. Unsaved edits win until they are written. A write refused with `conflict` (the Agent wrote first) reloads the file: the Agent's text wins, and the footer says so. A change from outside reloads an open editor (`version`).
  - A new note is a file `panels/canvas/note-<time><random>.md`, made before the element (one undo step). Deleting the element, or undoing its creation, keeps the file. A missing file shows a message; typing makes it again.
  - `terminal` (`elements/TerminalNode.tsx`): a new Session Terminal tab (`terminalOpen`), drawn by the kit's `TerminalView` with `scale` set to the board's zoom once the zoom has not changed for 150 ms. Interact mode focuses xterm; leaving it blurs xterm. Deleting the element does not close the tab (undo brings it back). Tabs live while the app runs: when the element's tab is gone, the element offers "Start a new shell" (a new tab, not an undo step).
  - Copy, paste and duplicate copy the element. A note copy gets a new file with a copy of the text (made before the element; one undo step). A terminal copy gets no shell (`terminalId` 0, `NO_TERMINAL`) and offers "Start a new shell" (step 10).
  - Terminal tabs are numbered from 1 again in each run of the app. So when `CanvasStore` loads, a terminal element whose tab is not open now gets `NO_TERMINAL` (not an undo step), and a new tab never shows in an old element (step 10).
  - Agent: `canvas_get` gives a note `absPath` (its file), and `query` searches the note's text. `canvas_edit` creates a note (`type: "note"`, optional `markdown`; the file is made first, and the answer gives `notes: {id: {path, absPath}}`) and moves or resizes notes and terminals with `update`; it does not create terminals. `canvas_view` draws a note's text and a terminal's frame (no output).
  - Finder: a note is found by its text once read, and its row title is its first line.
  - Fixes found on the way: in dev (StrictMode), `CanvasRequest` answered each request twice, so a `canvas_edit` applied twice. The browser mock was made twice, so the `window.__harnessMock*` hooks went to the unused one.

## 6. Master chat

- `src/chat/MasterChat.tsx`: the kit transcript and prompt box in a floating card.
  - Header: status dot and minimize.
  - Resize from the edges. Snap spots: bottom left (default), bottom center, right.
  - Minimized: a pill with the status (working, needs your OK, idle) and the unread count. ⌘J toggles it.
- A permission request expands it, as in chat.
- Selection chip: a `PromptContext`-style chip in the prompt box. While it shows, each message sends a Markdown attachment that lists the selected elements (id, type, text, bounds, connected arrows) and the visible area.
- Turn receipt: after a Turn with `canvas_edit` calls, a row like "Canvas: +2 elements, moved 3" with **Show** (pan and zoom to them) and **Undo** (one step).
- Built (step 4, part B):
  - `src/chat/`: `MasterChat` (rendered inside `BoardView` as its child, so it has the board and React Flow but none of the board's input handling), `layout.ts` (spot, size, minimized; key `harness.canvas.chat.{session}`; bad or missing data reads as the default), `selection.ts` (chip label and the `canvas-selection.md` attachment), `receipts.ts`, `reducer.ts` (`createReducer` with no tool decoder).
  - The kit got `useChatLog(api, reducer)` (moved from chat's shell), `TranscriptSlots.afterRow` (the receipt row) and `TranscriptList.columnClassName`.
  - At the right spot the card takes the full height; the style panel and zoom bar move left of it (`--cv-chat-right`). Bottom spots keep 300 px free at the bottom right (zoom bar and Finder).
  - Agent changes: `CanvasStore.apply(ops, { origin: threadId, turn: turnId })`. They go in one undo step per Turn and are kept as `AgentGroup`s; the board outlines them in violet for 3 s. Undo uses `UndoHistory.undoKey`, which also works under later user steps.
  - Changed after review: the Turn comes from the core (`FrontendRequest.turn_id`, the calling Thread's running Turn), not from React effects. The undo key is `agent:<thread>:<turn>`, so two Turns never share a step, also when the board was not on screen. Receipts are derived (`receiptsFor`): one per ended Turn with changes, under the Turn's last row (`turnAnchors`: the kit's user item has `turnId`). A change without a Turn (`turn_id` null) is its own undo step and gets no receipt.

## 7. Side chats

- ⌘ + double-click creates a `pin` element with the right anchor and opens a small composer next to it. The composer has a Fresh or Fork switch (default Fresh) and shows "Context: N nearby".
- The first message calls `startSideThread({ source: Fresh | Fork, ... })` with no `TextAnchor`. The pin's `threadId` ties the Thread to the board, so no core anchor change is needed.
- Nearby context: computed in TS from the document (anchor, radius 600 canvas px, arrow neighbours) and sent as a Markdown attachment on the first message. Later messages get no automatic context. The agent can call `canvas_get`.
- The side chat popover (kit transcript and prompt) shows the anchor and nearby elements as chips. Actions: Resolve (`ResolveSideThread`, which exists), Reopen, Send summary to Main, Delete.
- Pin states: closed (title and unread count), working, resolved (faded, hidden unless "Show resolved" is on). Below 30% zoom only the dot shows.
- The pin title comes from the Thread title.
- Built (step 6):
  - `src/side/`: `nearby.ts` (pure: `nearbyOf` and the `canvas-side-chat.md` attachment), `SideChats` (pins, composer and chat in screen space over the board, one layer next to the Master Chat), `PinComposer`, `PinChat`, `pinState.ts`. `src/doc/pin.ts`: a pin's tip is at the top right corner of its element or area, or at its point; a pin on an element follows it. `view/Chats.tsx` folds the Session Log once for the Master Chat and the side chats.
  - The pin element is created when the first message starts the Thread, not on ⌘ + double-click: until then the composer and a draft marker are UI state only. So no pin without a `threadId` is ever written, and the schema (v1 already had `pin`) did not change. The pin's creation is one undo step.
  - Starts: ⌘ + double-click (an element under the pointer, else the point), the side chat tool (C: a click on a point or element, a drag on an area), and "Side chat here" in the element menu.
  - Pins are not React Flow nodes. ⌘A selects no pins. `canvas_get` gives a pin's `x`, `y`, `w`, `h` where it is now; `canvas_view` draws pins as markers.
  - Send summary to Main: the side Thread's last reply goes to the Main prompt box as a quote (chat's `sendReplyToMain`, now in the kit) and the Master Chat opens. Delete removes the pin (undoable); the Thread stays in the Session Log.
  - A side Thread's Turns get receipts in the pin's chat (`useReceiptSlots(threadId, rows, running)`, shared with the Master Chat).
  - Unread counts and "Show resolved" are per window, in memory. The mock now keeps attachments of side Thread prompts.

## 8. Agent tools and instructions

- Frontend Tools in `src/tools.ts`, all with `replies: true`; `canvas_edit` also with `effect: "write"` (authorized as kind `frontend_tool`, allowed by default; the reads as kind `read`). The `Request` component answers them through `CanvasStore`, so they work while the board is not on screen.
  - `canvas_get({ ids?, area?, query? })`: elements with their measured sizes, plus pins with their thread ids.
  - `canvas_edit({ ops })`: checked against the schema and applied as one undo group. Returns the new ids.
  - `canvas_view({ area | ids })`: an image of the area, using the capture approach in `explorations/2026-11-04-artifact-image-capture.md`.
- Notes: a `note` element's markdown is a file in `panels/`, so the agent edits it with its normal Edit tool (ADR 0023). `PanelSourceChanged` updates the board. Built in step 9 (see section 5).
- `instructions.md` (short): the element types, that positions are canvas px, that the tools exist, and to prefer ops over full rewrites.
- `crates/harness-core/prompts/harness.md`: no change, unless the panel wording does not fit the canvas.
- Built (step 5):
  - `src/tools.ts` (schemas, descriptions; `gen-manifests` reads it). `src/agent/`: `get.ts` (filters, `arrows` per element, cut at 40k chars), `edit.ts` (agent ops to doc ops, `ref`s, all or nothing with the op's index), `area.ts` + `StaticBoard.tsx` (`canvas_view` draws the board without React Flow, off screen with the kit's `useCapture`, longest side 1568 px), `answer.tsx`, `Request.tsx`.
  - Core: `FrontendRequest` has `thread_id` (the calling Thread: `canvas_edit` applies with it as `origin`) and `frontend_id`. The host takes the `Request` of the Session's own Frontend (`requestView`). Frontend Tools were already per Session Frontend: a canvas Session gets no `render_ui`.
  - `harness.md` unchanged: `instructions.md` says its `render_ui` panel words do not apply.
  - One window answers each request: every window that mounts `FrontendRequests` claims it first (`ClaimFrontendRequest`), the core gives it to the first claim only, and only that window runs the `Request`. A window that shows the Session claims at once, others after 400 ms, so the window with the board on screen gets the undo step and receipt. A window that claims and closes before it answers leaves the Agent waiting until the 60 s timeout.

## 9. Drop and paste images and files

- Core: new `Command::AddCanvasFiles { session_id, files: Vec<AttachmentInput> }`.
  - It copies the files into `frontend/canvas/files/` and returns each file's relative path, name, size and mime, plus `naturalW` and `naturalH` for images.
  - On a name clash, add a suffix. Never overwrite.
  - Model it on `AddNoteImages` and `attachments.rs`.
  - Size limits: images 20 MB, other files 100 MB. Change these if needed.
- Input sources:
  - Tauri drops through `onFileDrop` (`packages/api/src/platform/files.ts`), which gives real paths.
  - HTML5 drop and paste give bytes (`AttachmentInput` `data`).
  - Elements are placed at the drop point, or at the view center for a paste.
- `image` element: shown at its natural size, at most 480 px wide, keeping the aspect ratio. Loaded with `FrontendReadImage` (base64, allowed by the CSP `data:`). `crop` stays `null` in v1.
- `file` element: icon, name, size. Double-click opens it in the default app. The context menu offers "Show in Finder".
- The agent sees both in `canvas_get`, with the absolute path, so it can read them.
- Deleting an element does not delete the copied file. It may be in the undo stack. Cleaning up unused files comes later.
- Built (step 7):
  - Core: `AddCanvasFiles` (`session/canvas_files.rs`) returns `CanvasFiles { files }`: `path` (relative to `frontend/`, in `canvas/files/`), `name`, `size`, `mime`, `natural_w`/`natural_h`. All files are checked before any is written: one too large file refuses all. Images are PNG, JPEG, GIF and WebP only (other types, SVG too, become file elements); their size comes from the file header, with a JPEG's EXIF rotation applied. Stored names use safe characters; an image gets the extension of its type, so `FrontendReadImage` reads it. Path inputs are copied with `std::fs::copy`, which keeps the macOS quarantine flag.
  - Core: `OpenCanvasFile { session_id, path }` opens a file directly in `frontend/canvas/files/` with `open`. `FrontendFile` (from `FrontendReadFile`) now has `path`, the file's absolute path: `CanvasStore` takes `frontend/` from it for `absPath`.
  - Changed after review: the commands are generic Frontend commands. `FrontendAddFiles { session_id, dir, files }` copies into `frontend/<dir>/` (`dir`: plain names, not `tools` or `files`, the core's folders) and returns `AddedFiles { files: AddedFile[] }`; the canvas passes `dir` `canvas/files` (`FILES_DIR`), so paths in existing documents are unchanged. `FrontendOpenFile { session_id, path }` opens a regular file (not a link) in a folder of `frontend/`: never a top-level file (the Frontend's documents) and never in `tools/` or `files/`. Module `session/added_files.rs`.
  - Kit: a `DropZone`'s `drop` gets the drop point. The board is a drop zone, so a Tauri drop over the board does not go to the Master Chat's prompt box.
  - Canvas: `doc/files.ts` (pure: `imageBox`, `layoutAround` in rows of 4 centered on the point, `fileElements`, `inputsOf`, size checks before reading), `ImageNode` (resize keeps the aspect ratio) and `FileNode` (`FileCard`, shared with `canvas_view`). Images load through `CanvasStore.image` (the kit's image cache). A paste takes board elements from the text first, else the clipboard's files. Double-click on a file opens it; the element menu has Open and Show in Finder (`revealPath`, app only) for a file or image. A refused drop shows a notice over the board.
  - Agent: `canvas_get` adds `absPath` to image and file elements. `canvas_view` reads the images in the area first and draws them; one it cannot read is a box with its path.
  - Not tested in the real app yet: a drop from Finder (Tauri paths) and a pasted screenshot.

## 10. Finder

- An icon button next to the zoom bar. A dot shows unread side chats. ⌘F opens the panel with focus in the search field.
- Floating panel:
  - Search field.
  - Filter chips: All, Chats, Elements.
  - One row per element: type icon, title or text, age. Newest first, by `createdAt`.
- Search: case-insensitive match over `label`, `text` and arrow `label`. Matches get a highlight on the board.
- A click on a row pans and zooms to the element. On a pin, it also opens the side chat.
- Built (step 8):
  - `src/finder/`: `search.ts` (pure: `finderList` filter, search and sort, `finderHits`, `finderTitle`, `finderBox`, `shortAge`, and the stored state), `Finder.tsx` (`FinderButton` left of the zoom bar, the panel above it, the highlight).
  - Search: label, text, arrow label and a pin's title. File and image names are not searched (v1). Ties in `createdAt`: the element on top first. Enter goes to the first row.
  - ⌘F works in the whole window, also while typing (like ⌘J). Escape in the panel closes it; on the board, Escape closes the side chat first, then the Finder.
  - Open and the filter are kept per Session (`harness.canvas.finder.{session}`); the query is not.
  - A row click centers the element in the part of the board the Master Chat leaves free (`freeArea`), at most at 100% or the current zoom if higher, and selects it. `cameraFor` is shared with the receipt's Show.
  - Resolved side chats are listed faded, with "resolved" in place of the age. A click turns on "Show resolved" and opens the chat. The "Show resolved" button hides while the Finder is open (the panel covers its place).
  - `SideChats` puts each pin's unread count and the resolved pins in `UiState` (`unread`, `resolved`): the button's dot and the rows' counts.
  - Step 6 fixes: the element menu no longer takes the focus back from the composer of "Side chat here"; the open side chat card is in its own layer above the Master Chat (and the Finder).

## 11. Docs and preview

- The browser mock gets a canvas fixture Session with made-up data only.
- Preview: run `app-alt-port`, open the canvas Session, check the console.
- `AGENTS.md` layout section: add `frontend-canvas` and `frontend-kit`.
- Built (step 10):
  - The "Trip board" fixture (`packages/api/src/mock/fixtures/canvas.ts`) has one element of each type: rect, ellipse, text, arrows (one with a label), a note (`panels/canvas/note-route.md`), an image (an SVG sketch served as the image's data), a file, a terminal (tab 2, open in the mock), a Master Chat Turn, and two pins with side chats (one resolved). A reload gives the same board.
  - Fixes: copied notes and terminals (section 5); old terminal links on load (section 5); a receipt's Show centers in the part the Master Chat leaves free (`freeArea`, as the Finder); the Finder stays clear of the style panel (below it when there is room, else left of it); replies the log load brings no longer count as unread (pins and the minimized Master Chat).
  - `AGENTS.md` already listed both packages (step 2 and 4).
  - Fixes after the first real-app test:
    - Element text is not selectable outside edit or interact mode (`canvas.css`), and a press on the empty board starts no browser text selection (`BoardView`), so a marquee over a note or the Master Chat selects elements, not text. The Master Chat transcript stays selectable.
    - Islands layout: the board is one island, like the chat (`View.tsx`: rounded, one gap from the sidebar and the right edge, under the Session header, down to the bottom). Flat layout is unchanged.
    - Minimap (`view/Minimap.tsx`, `view/minimapState.ts`): a button left of the Finder button shows React Flow's `MiniMap` above the zoom bar. Drag pans, wheel zooms. Shapes and texts in their color, other elements grey; pins and arrows are not on it. Open is kept per Session (`harness.canvas.minimap.{session}`, default off). No shortcut. The Finder, then "Show resolved", stack above it in one column that stays clear of the style panel (below it, else left of it); "Show resolved" moved from `SideChats` into that column (`ResolvedToggle`).
    - Style panel: collapsible to its title row (`harness.canvas.styleCollapsed`, all canvases). Its controls scroll under a max height; when it would touch the toolbar (`data-cv-toolbar`), it moves below the toolbar row.
    - Side Thread start: the kit's `startSideThreadWith` is `api.startSideThread` + `sendFirstMessage`. Side chats and the canvas pin composer use the first; chat Inline Threads use `sendFirstMessage` directly, because they do their own steps between start and send (draft restore on failure, `setStarted`).

## 12. Verify

- Unit tests:
  - document parse and migrations (with the old-format fixture)
  - ops and their inverses
  - nearby-context selection
  - Finder filter, sort and search
  - `AddCanvasFiles` name clashes and limits (Rust)
  - `FrontendWrite` `base_hash` conflict (Rust)
- Frontend Tool tests: `canvas_get`, `canvas_edit` and `canvas_view` through `FrontendRequest`, with the fake agent.
- `bun run typecheck`, `bun run test`, `bun run check:rust` and `bun run check:generated`.
- Manual checks for the real Tauri app (WKWebView). The browser mock and the tests cannot check these:
  - Drop files from the macOS Finder (Tauri paths): images and other files, placed at the drop point.
  - Paste a screenshot (Cmd+Shift+Ctrl+4, then Cmd+V on the board): an image element.
  - Open and Show in Finder on a file and an image element; double-click on a file element.
  - A canvas terminal runs a real shell: type, run a program, `exit`, then "Start a new shell".
  - xterm text selection in a canvas terminal at 50% and 200% zoom.
  - A terminal at high zoom (400% and more): the WebGL canvas is not too large or blurry.
  - Restart the app: a terminal element of the earlier run offers "Start a new shell", and a new terminal does not show in it.
  - A note round trip: the user types in a note, the Agent changes the file with its Edit tool, the board shows the Agent's text (the watcher and `PanelSourceWrite` with `base_hash`).
  - Text and label editing at 50%, 100% and 200% zoom in WebKit.
  - `bun run dev` (StrictMode): one `canvas_edit` applies once (one receipt, no doubled elements).

## Order

Each phase can land and be tested alone.

1. ADR, glossary, package skeleton, registration (1, 2).
2. Canvas Document, `FrontendWrite` conflict check, file watch (4).
3. View with shapes, text and arrows ported from the spike (5, without note and terminal).
4. Kit moves for transcript and prompt (3.1 to 3.4), then the master chat (6).
5. Agent tools and instructions (8).
6. Side chats (7).
7. Drop and paste images and files (9).
8. Finder (10).
9. Note and terminal elements (3.5, 5, 8 notes).
10. Docs, preview fixture, full verify (11, 12). Built.

## Decisions (accepted 2026-12-02)

1. Canvas tools are Frontend Tools in TS, answered by `Request` (the `view_artifact` precedent, ADR 0012).
2. Dropped files go to `frontend/canvas/files/` in the Session Directory, not the Workspace.
3. Images load as base64 through `FrontendReadImage` in v1. Add a `harness-file:` scheme if it gets slow.
4. The shared package is `@harness/frontend-kit`.
5. `canvas_edit` needs no user approval. Edits are undoable and get a receipt.
6. v1 assumes one window per Session. `CanvasStore` has one writer; the `base_hash` check guards against data loss.
7. A note element is a markdown file in `panels/`, edited by the agent with its normal tools.
