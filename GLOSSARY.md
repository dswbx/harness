# Harness

A desktop host for ACP-compliant agents. It provides the shared building blocks (agent communication, sessions, git, tools) that purpose-built frontends assemble into different working environments.

## Language

### Actors

**Harness**:
The system being built here: the shared core plus the app that hosts its frontends.
_Avoid_: host, shell, app (when meaning the core)

**Agent**:
An external program that speaks ACP and does the actual AI work, e.g. Claude Code, Codex, Gemini CLI.
_Avoid_: agent harness, harness (for the external program), backend

**ACP Registry**:
The public catalog of ACP Agents with install recipes, from which the Harness offers and installs Agents.
_Avoid_: marketplace, agent store

**Custom Agent**:
An Agent the user adds by hand rather than from the ACP Registry.
_Avoid_: local agent, manual agent

**Agent Account**:
One named sign-in of an Agent with its own config folder and env; chosen when a Session is created. An Agent with none set up has one implicit account, Default, which uses the Agent's own folder.
_Avoid_: profile, login, identity

**Folder Rule**:
A glob on a Session's folder (the user's source folder, not the Worktree) that picks an Agent Account; the first match wins, else the default account.
_Avoid_: mapping, routing rule

### Sessions and frontends

**Session**:
One working environment the user manages, bound to exactly one Frontend for its whole life and made of one Main Thread plus any Side Threads.
_Avoid_: chat, conversation, workspace

**Turn**:
One user prompt in a Thread plus all the Agent's work in response, until the Agent stops.
_Avoid_: prompt turn (in prose), exchange, round

**Task List**:
The Agent's live list of steps and their statuses for the work it is currently doing in a Thread; owned and updated by the Agent.
_Avoid_: plan, todo list, tasks (a **Task** is a different thing: the user's own work item)

**Plan**:
A proposal the Agent drafts for the user to review before it acts.
_Avoid_: task list, spec

**Plan Mode**:
An Agent mode in which it drafts a Plan instead of acting.
_Avoid_: planning mode, read-only mode

**Quick Session**:
A Session with no folder from the user; the Harness makes an empty folder for it, which goes with the Session (ADR 0020).
_Avoid_: chat, scratch session

**Quick Overlay**:
A floating, always-on-top window that a global shortcut opens over any app: its prompt box starts a Quick Session, which then stays on top as a small chat (ADR 0022).
_Avoid_: popup, HUD, launcher, spotlight

**Window Context**:
What the user was looking at when the Quick Overlay opened: the frontmost app and, when permissions allow, its window title, page, file, folder and selected text. It shows as a removable chip in a new prompt and goes with the first message (ADR 0022 Phase 3).
_Avoid_: screen context, app context

**Command Overlay**:
The ⌘K dialog in the main window: one input that searches the Search Index and jumps to Sessions, Panels and Commands, with a preview of the selected row. Prefixes pick a scope: `>` Commands, `@` Sessions, `#` Panels, `/` messages (ADR 0037).
_Avoid_: command palette, spotlight, Quick Overlay (that is the separate floating window)

**Smart mode**:
The Command Overlay mode that adds semantic search to full text: it also finds messages and files by meaning, and marks hits found only that way with a "Meaning" badge. It needs semantic search turned on in Settings. Tab and Shift+Tab switch modes (ADR 0037).
_Avoid_: AI search, smart match

**Embed Helper**:
`harness-embed`: a separate program that turns text into vectors for semantic search. The core runs it as a child process, and the user downloads it with the model when they turn on semantic search (ADR 0037).
_Avoid_: embedding service, model server

**Voice Recording**:
One stretch of speech the user records in a Session with voice input on: from start to stop, cancel or discard. The local `harness-voice` helper turns it into text, and the core merges the words with the UI actions of the same time. Its text goes into the prompt box for review; the user sends it. Id `rec_<uuid v7>` (ADR 0047).
_Avoid_: dictation, voice note, voice message

**Voice Bundle**:
The files of one Voice Recording in `voice/<recording id>/` of the Session Directory: `recording.json` (settings, models, clock, outcome), `audio.wav`, `decisions.jsonl`, `actions.jsonl` and `timeline.md`. `harness voice replay` runs it again to debug a wrong transcript (docs/debugging.md). Its audio is deleted after `keep_audio_days`; the rest stays (ADR 0047).
_Avoid_: voice log, recording folder

**Archived Session**:
A Session set aside by the user: its work is preserved and it can be restored, but its Worktrees no longer occupy disk.
_Avoid_: closed session, inactive session

**Thread**:
One line of conversation inside a Session, backed by one Agent Session at a time and with its own Agent.
_Avoid_: branch, subagent, chat

**Main Thread**:
The Session's primary Thread; every Session has exactly one.
_Avoid_: main chat, root thread

**Side Thread**:
A secondary Thread in a Session (e.g. sidechat, btw window) that never feeds the Main Thread's Agent context unless the user explicitly says so.
_Avoid_: subthread, branch, sidechat (as the general term)

**Inline Thread**:
A Side Thread anchored to quoted text in a finished Main Thread agent message. It shows in a popover beside that text and always starts as a fork. Resolving it hides its highlight; it stays in the Session Log (ADR 0031).
_Avoid_: comment thread, annotation, inline comment

**Anchor**:
What ties an Inline Thread to text: the quote, up to 32 characters of text before and after it (prefix and suffix), and the `seq` of the message's first agent chunk (ADR 0031).
_Avoid_: selection, position, offset

**Sub Session**:
A whole Session (own Session Log, Agent process and Worktree) that the Agent of another Session, its parent, started with the `session_start` tool; it shows under the parent, and archive and delete follow the parent (ADR 0026).
_Avoid_: subsession, child session (in prose), subagent, Side Thread

**Notice**:
The message the Harness sends a parent's Agent, as one prompt once it is idle, when a Turn it started in a Sub Session ended or the Sub Session waits for the user (ADR 0026).
_Avoid_: alert, callback

**Subagent**:
An Agent's own internal helper (e.g. Claude's Task tool) that works inside a Thread and shows in the Subagents Panel; it has no Session Log or Workspace of its own and the Harness does not manage it.
_Avoid_: Sub Session, Thread, child agent

**Harness Context**:
What the Harness tells the Agent about itself, its Frontend and the Session, sent as a `<harness_context>` block before the first prompt of each Agent Session (ADR 0014).
_Avoid_: system prompt

**Session State**:
One free JSON document per Session that the Agent and the Frontends share and change with patches; kept in the Session Directory and logged as `StateChanged` (ADR 0015).
_Avoid_: store, app state

**Context Seed**:
What a Thread starts with from elsewhere in the Session: nothing, a fork of the Main Thread's Agent Session, a summary of the Main Thread (ADR 0018).
_Avoid_: initial context, prefill

**Agent Session**:
The Agent's own ACP session backing a Thread; a Thread may span several Agent Sessions over time (e.g. after the Agent lost its context or was switched), each start after the first being an explicit, visible boundary in the Session Log.
_Avoid_: ACP session (in prose), backend session

**Frontend**:
A kind of purpose-built working environment (e.g. chat, canvas, the Event Inspector) chosen when a Session is created and fixed thereafter; it may keep its own Session-specific state.
_Avoid_: UI, client, mode

**Frontend Manifest**:
A Frontend's self-description to the Harness: its identity, the Frontend Tools it declares, and what it needs from the Harness.
_Avoid_: plugin manifest, config

**View**:
One live rendering of a Session by its Frontend, such as a window or pane; a Session may have several Views at once, all of the same Frontend.
_Avoid_: window, tab, subscriber

**Panel**:
A piece of a View docked beside or under the main content, shown in a Zone and toggled from the Stripe (e.g. the chat's Changes, Terminal, Events, Side chats, Artifacts, References, or a `render_ui` item placed left or right; ADR 0019).
_Avoid_: tab, pane, sidebar

**Panel window**:
An OS window that shows one Panel of one Session, popped out of the main window; the main window shows the Panel as closed until it docks back, then it shows in its Zone again. Closing the window (red X) docks it hidden: its Stripe icon opens it. It stays bound to its Session and reopens after quit and relaunch (ADR 0032).
_Avoid_: popout, detached panel, floating panel

**Panel family**:
Panels the Agent creates at runtime (the `render_ui` items placed left or right), defined once as a family instead of one by one: each instance is a Panel with the id `<prefix>:<key>` (ADR 0025).
_Avoid_: dynamic panel, panel group

**Web panel**:
A Panel that shows a web page in a frame (`WebSurface`). An App panel is a Web panel bound to an App; a browser tab (later) will be one bound to any URL (ADR 0035).
_Avoid_: browser panel, iframe panel

**App panel**:
The Panel of one App (`app:<id>`, a Panel family): it shows the App's page through the Harness proxy while it runs, a Start button while it is stopped, and its logs in a drawer (ADR 0035).
_Avoid_: preview panel, app tab

**File-backed panel**:
A `render_ui` item whose content is a Markdown (`.md`) or HTML (`.html`, shown like an Html node) file the Agent writes in the Session's `panels/` folder (in the Session Directory), named by `source` instead of a `root` tree; the Panel follows the file as the Agent edits it (ADR 0023).
_Avoid_: file panel, live file, source panel

**Shared Artifact**:
An artifact (a `render_ui` item, a file-backed panel, or a diagram or table from a message) moved out of its Session into `<data dir>/shared/<id>/` with its own state; any Session can attach it and show it as a Panel, and it can be opened without a Session (ADR 0024).
_Avoid_: document, global artifact, pinned artifact

**Canvas Document**:
The board of a canvas Session: one JSON file, `frontend/canvas.json` in the Session Directory, that lists its Elements in z-order. Not part of the Session Log (ADR 0033).
_Avoid_: board file, canvas state, scene

**Element**:
One item on a canvas board: a shape, text, arrow, brace, icon, Frame, note, html, terminal, image, file, link, Task Card, Pin or Comment (ADR 0033, ADR 0049).
_Avoid_: shape (for all kinds), node, object, item

**Brace**:
A canvas Element drawn as a curly brace in its box: two halves meet in a tip in the middle of the side it `facing` points to. It marks a few Elements as belonging together, with an optional label placed by `labelAt` (default: the tip's side). The label sits outside the box and is decoration: selection, hit test and arrow binding use the box only. The user draws it with the brace tool (B) and the Agent makes it with `canvas_edit`.
_Avoid_: bracket, curly, grouping (that is a Group)

**Group**:
A set of canvas Elements the user selects, moves, resizes, copies and deletes as one: an id in each member's `groups` (innermost first), so Groups nest. No container Element and no change to z-order (the Canvas Document stays version 1). The user makes one with ⌘G and the Agent with `canvas_edit` `group`. Double-click drills in one level.
_Avoid_: frame (that is a Frame), container, layer

**Frame**:
A canvas Element that is a named area holding other Elements: those whose `frameId` is its id. Its members move with it and are clipped to its edge; it is drawn behind every other Element. Membership follows the place: an Element joins the open Frame its center is in when it is made or moved, and a Frame takes what lies wholly inside it when it is made or resized. A Frame can be in a Frame (its `frameId`); moving, deleting and copying a Frame take everything in it (ADR 0044). Collapsed, it is a Subcanvas (ADR 0043). The user draws one with the frame tool (F) or wraps a selection (⌘⌥F); the Agent makes one with `canvas_edit`. Not the `frame` field of a note or html element (its card), and not an Html frame.
_Avoid_: section, artboard, container, Group

**Subcanvas**:
A collapsed Frame. The board shows it as a small card with a map of its members and hides the members. It opens in a fixed-size window over the board, with its own camera to pan and zoom. Its members keep their board position. The Agent uses local coordinates (0, 0 is the Frame's top-left corner) with `in` on `canvas_get`, `canvas_view` and `canvas_edit`. The user makes one with "Turn into subcanvas" and undoes it with "Turn back into frame", both in the menu. It can hold Frames but not a Subcanvas (ADR 0043, ADR 0044).
_Avoid_: folded frame, Group

**Run**:
A piece of an Element's text with its own marks (`bold`, `italic`, `underline`, `strike`, `size` s to xl). An Element's `runs` cut its one text field (`text`, or `label` for shapes, arrows, braces and icons) into Runs. The plain field stays the truth: `runs` count only while their texts joined equal it, else the plain text is drawn (ADR 0048).
_Avoid_: span, rich text field, style range

**Icon**:
A canvas Element showing one Lucide icon by its kebab-case `name`, in a square box, with an optional label placed by `labelAt` (default below). The user picks it from the icon picker (I) and the Agent names it in `canvas_edit`, which fails for a name Lucide does not have. An icon this build cannot find draws as a dashed box with its name.
_Avoid_: emoji, sticker, symbol

**Issue Chip**:
A chip for a Linear issue in a prompt or a message. It shows the issue key and its live state (cached, ADR 0045). A Linear URL always makes one; a bare key makes one only for a prefix the user listed in Settings.
_Avoid_: ticket badge, issue link

**Integration**:
An outside service the Harness reads with the user's own key, set up in Settings › Integrations (Linear; GitHub through `gh`). The key stays in the Keychain or the environment, never in a JSON file (ADR 0045).
_Avoid_: connector, plugin

**Link Preview**:
What a web page says about itself (title, description, site name, image, icon), read by the core from the page's Open Graph tags (else its `<title>`, meta description and icon) with `FrontendLinkPreview`. A canvas `link` element keeps a copy, so its card shows offline (ADR 0036).
_Avoid_: unfurl, embed, OG data

**Task Card**:
A canvas Element (`type: "task"`) that shows one Task, live from the task list: the board keeps only its box and `taskId`. One card per Task per board; deleting the card does not delete the Task, and a card whose Task is gone shows as deleted (ADR 0041).
_Avoid_: task node, task shape, sticky

**Comment**:
An Element on a canvas board that holds a plain-text message thread written by the user. It is anchored like a Pin: to an Element, a point or an area. It has no Side Thread and the Agent does not reply or write it; the Agent only reads it. A Comment is open or resolved; resolved Comments are hidden on the board and listed in the comments panel (ADR 0049).
_Avoid_: annotation, pin, side chat

**Pin**:
The place of a Side Thread on a canvas board: an Element tied to another Element, a point or an area, which opens that Side Thread. It is made when the first message starts the Side Thread (ADR 0033).
_Avoid_: marker, side chat (for the pin itself)

**Master Chat**:
The canvas Frontend's floating chat of the Main Thread; it stays in screen space and does not pan or zoom with the board (ADR 0033).
_Avoid_: main chat, floating chat, assistant panel

**Finder**:
The canvas Frontend's floating panel that lists and searches the board's Elements, newest first (ADR 0033). Not the macOS Finder.
_Avoid_: outline, layers panel, search panel

**Folder Diff**:
The diff window for a folder's git repository with no Session (`harness diff`, ADR 0030): the same viewer as a Session's diff, without Review Comments.
_Avoid_: repo diff, standalone diff

**Task**:
A work item of the user, kept across Sessions in `<data dir>/tasks/<id>/` and not part of the Session Log; it records the Session it was created in and can be linked to others. Not the Agent's Task List (ADR 0028).
_Avoid_: todo, ticket, issue (for a Task), Task List

**Topic**:
A Task that has subtasks; not a separate thing, only a Task with children (ADR 0028).
_Avoid_: project, epic, folder

**Dependency**:
A Task's link to another Task it waits on (`blocks`) or comes after (`follow_up`), stored only on the waiting Task; loops are refused (ADR 0029).
_Avoid_: edge, relation, link

**Dependency Line**:
The line a canvas board draws from one Task Card to another for a Dependency (A → B: B waits on A), solid for `blocks`, dashed for `follow_up`. Derived from the Tasks' `deps`, not saved in the Canvas Document and not an Element (ADR 0041).
_Avoid_: dependency arrow, edge, link (for the line)

**Property**:
A free key-value pair on a Task, such as `component: spark-platform`; views can group Tasks by any key (ADR 0029).
_Avoid_: label, tag, custom field

**Session Note**:
The one Markdown note of a Session, typed by the user and stored as `note.md` in the Session Directory; not part of the Session Log, and the Agent reads it but does not write it (ADR 0028).
_Avoid_: scratchpad, memo, Plan

**Review Comment**:
A comment on one line of a diff or a file, kept in the Session Log (`CommentAdded`, ADR 0027). The user's starts pending (a draft, editable and deletable), becomes open when a prompt carrying it is sent (then immutable), and is resolved by the user or the Agent; the Agent can also add and list them (`comment_add`, `comment_list`, `comment_resolve`). Ids `c1`, `c2`, ... No replies. Quotes of chat, plan or artifact text are not Review Comments.
_Avoid_: annotation, note, thread

**Reference**:
A PR, file or link named in a Session's user or Agent messages, one per target with its mentions; the chat's References Panel lists those that exist. Derived from the chat Items (`references.ts`).
_Avoid_: citation, mention (a mention is one place a Reference is named)

**Zone**:
One of six places a Panel can be docked (left top, left bottom, bottom left, bottom right, right bottom, right top); a Zone shows one Panel at a time and the user can move Panels between Zones.
_Avoid_: slot, area, dock

**Stripe**:
The strip of icons along the left or right edge of a View, one icon per Panel, grouped by Zone; click toggles the Panel, dragging moves it to another Zone.
_Avoid_: toolbar, activity bar

**Session Directory**:
Storage the Harness owns for one Session, separate from its Workspace, holding that Session's state including whatever its Frontend Tools produced.
_Avoid_: session folder, data dir, workspace

**Session Log**:
The Harness's own append-only record of everything that happened in a Session; the source of truth Views render from, independent of the Agent's memory.
_Avoid_: transcript, history, chat log

**Search Index**:
A cache the core builds from the Session Logs, panel files, Shared Artifacts and Tasks, used only to answer search (`<data dir>/search/`). Never a source of truth: deleting it or "Rebuild search index" gives the same results. Terminal and App output is not indexed, only scanned live while in memory (ADR 0037).
_Avoid_: search database, catalog

### Workspaces

**Workspace**:
The set of folders one Session's Agents work in, defined for that Session alone when it is created and fixed thereafter; one folder is primary.
_Avoid_: project, working directory, repo

**Workspace Folder**:
One folder in a Workspace: an existing folder used as is (which other Sessions may also use), a Worktree, or the folder the Harness makes for a Quick Session.
_Avoid_: root, mount, directory

**Worktree**:
A git checkout the Harness creates from a chosen starting point (e.g. a branch) for exactly one Session, and which belongs to that Session alone.
_Avoid_: checkout, clone, sandbox

**Terminal**:
A user's shell of one Session (a Session can have several, shown as tabs), running in its primary Workspace Folder; a live byte stream outside the Session Log, kept while the Harness runs and ended when the Session is archived or deleted, or the tab is closed.
_Avoid_: console, shell panel

**App**:
A process of one Session that the Harness starts, watches and stops, bound to a localhost port (e.g. a dev server the Agent built). Its definition is in the Session Log, its run state is live only, and it stops when the Session is archived or deleted or the Harness quits. A port-only App has no command: the Harness only checks a port the user runs (ADR 0035).
_Avoid_: server, preview, dev server (as names for the type)

**Workspace Template** (planned, not built yet):
A saved Workspace setup from which new Sessions can be composed; a convenience, never a prerequisite for creating a Session.
_Avoid_: project, workspace (for the saved setup)

**Composer**:
The place where the user sets up a new Session (Workspace, Agent, Frontend) before work starts, outside any Frontend.
_Avoid_: launcher, new-session dialog, wizard

### Capabilities

**Primitive**:
A shared capability the Harness owns (e.g. git status, create worktree), offered both to the Agent as a tool and to Frontends as an action, with one behaviour behind both.
_Avoid_: command, action, API (alone)

**Frontend Tool**:
A tool a Frontend declares for its Sessions; when the Agent calls it, the Harness records the call's output in the Session Directory and the Frontend interprets it whenever a View renders (e.g. `render_ui`). One that `replies` is a request instead: nothing is recorded, one window of the app claims and answers it, and the Agent gets the answer (e.g. `view_artifact`). Its `effect` says whether it reads or writes the Frontend's state (e.g. `canvas_edit`); the Permission Policy judges it as that.
_Avoid_: custom tool, plugin tool

**Harness MCP**:
The MCP server the Harness itself provides to every Agent Session, carrying the Primitives and the Session's Frontend Tools.
_Avoid_: core MCP, internal tools

**MCP Library**:
The MCP servers a user configures once in the Harness, from which each Session is given a selection for all its Agents.
_Avoid_: MCP config, integrations

**Custom Instructions**:
Text the user writes once in Settings, Global or for one repository (all its Worktrees share it), that the Harness adds to the Harness context on the first prompt of each Agent Session. Kept in the Harness data folder, never in the repository (ADR 0014 addendum).
_Avoid_: system prompt, rules, AGENTS.md (that is a file in the repository)

### Permissions

**Permission Policy**:
The Harness's rules deciding whether an Agent's request to act is allowed, denied, or put to the user; it applies the same way in every Frontend.
_Avoid_: permission settings, rules (alone)

**Permission Checker** (planned, not built yet):
An automated judge the Harness may consult for requests the Permission Policy would otherwise put to the user, for Agents without their own automatic mode.
_Avoid_: auto mode (that is the Agent's own feature), classifier
