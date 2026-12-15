# Canvas: the Agent can do what the user can

Status: accepted (2026-12-03).

The canvas is a board the user and the Agent work on together (ADR 0033). So far the Agent got a feature when someone thought of it: it can draw shapes, arrows, notes and html, but not every element type, and new user-side features (groups, icons, braces: `docs/plans/canvas-design-tools.md`) would again be UI first, Agent maybe later. A board where the Agent cannot group, align or restyle what it sees forces the user to finish its work by hand.

**Decision:** every change the user can make to the Canvas Document, the Agent can make too, through `canvas_get` and `canvas_edit`, wherever possible. A canvas feature is not done until its Agent path is.

Example: ⌘G groups the selection. The same PR adds a `group` op to `canvas_edit`, both call one pure function in `doc/`, and `instructions.md` gets one line.

## Rules

1. **One path.** A board action is a pure function over the Canvas Document in `doc/` (ops, make helpers). The View and `canvas_edit` both call it. No action lives only in a React handler.
2. **Same PR.** A new element type, field or action ships with: its schema in `doc/schema.ts` (and the manifest), the `canvas_edit` op or field, a line in `instructions.md`, and a test that the Agent's op gives the same document as the user's action.
3. **Document only.** Parity covers what is in the Canvas Document. View state (selection, camera, tool, edit mode, panels) is the user's and is not an Agent action; the Agent sees the user's selection as context (`canvas-selection.md`), it does not set it.
4. **Clear errors.** Invalid input (an unknown icon name, a missing element) fails the op with a message the Agent can act on, never a silent fix.

## Exceptions

What belongs to the user, not to the board:

- `pin`: a side chat is the user's own conversation; the user starts it.
- `terminal`: one of the user's shells; the Agent does not open or see them.
- `comment`: the user's own note. The Agent reads comments (`canvas_get`, `canvas_view`) but does not create, change, delete or move them ([ADR 0049](0049-canvas-comments.md)).

Everything else is in scope, including `link` (from a URL, its preview read like a user paste) and `image` and `file` (copied into the Session from a file the Agent names, like a user drop; only from the Workspace or the Session Directory, so the Agent cannot pull arbitrary files from the user's disk onto the board). These were user-only before this ADR; `docs/plans/canvas-design-tools.md` section 7 adds them.

## Consequences

- Every canvas feature costs a little more (op, instructions line, test), and `instructions.md` grows; keep each line short (ADR 0014).
- The Agent's edits stay undoable and outlined like today, so wider powers do not take control away from the user.
- A second canvas-like Frontend inherits the same expectation.
