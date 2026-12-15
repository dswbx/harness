# Canvas comments: the user's own notes on the board

Status: accepted (2026-12-14).

Users want to leave manual notes on the board: a plain-text thread on an Element, a point or an area. A Pin does a similar job, but it opens a Side Thread with the Agent. A note for the user, or for a teammate who opens the board later, needs no Agent.

**Decision:** a new Element type `comment`.

1. **Shape.** `{...base, type: "comment", anchor, messages, resolved}`. `anchor` is the same union a Pin uses: an Element, a point or an area. `messages` is a non-empty list of `{id, text, at, edited?}`; `text` is plain and non-empty. There is no author field. No Side Thread, no Agent replies.
2. **Same Canvas Document, version 1.** The fields are additive. An older build keeps the unknown Element type (`isUnknownElement`) and draws a placeholder at the marker box. Data an older build wrote loads unchanged.
3. **Detached is computed.** A Comment is detached when its anchor Element id is gone. Deleting the anchor Element keeps the Comment and its anchor; the marker moves to the last spot of the anchor. Undo of the delete re-links it. Nothing is stored for the detached state. (A Pin is converted to a point on delete; a Comment is not.)
4. **Resolved Comments** are hidden on the board and listed in the comments panel, which filters by open, resolved or all and searches the text. A resolved Comment opened from the panel shows on the board until its card closes.
5. **Undo.** The first post is one `create` (one undo step). Each reply, edit, message delete or resolve is one `update`. Deleting the last message deletes the Comment.
6. **Keys.** The comment tool is `C`. The side chat tool moves from `C` to `S`.
7. **The Agent reads, never writes.** `canvas_get` lists Comments with their box, messages, `resolved` and `detached`. `canvas_view` draws open markers. `canvas_edit` cannot create a Comment, and update, delete and move fail with "a comment is the user's". `instructions.md` says so in one line. This is an exception to ADR 0039 (parity), added to its Exceptions. Reason: a Comment is the user's own note, and an Agent that edits it would speak for the user. Pins stay deletable by the Agent; Comments do not.

**Not in v1:** turn a Comment into a side chat, re-anchor a marker, an author field. A Comment on a point or an area can be dragged: one `update` (anchor and box), one undo step; a drop does not attach it to an element, and one on an element follows that element.

## Consequences

- Old builds show a placeholder, not the Comment text. This is accepted.
- The marker code of Pins is shared (`isMarker`, anchor helpers in `doc/`), so both kinds sit and move the same way.
- Plan: `docs/plans/canvas-comments.md`.
