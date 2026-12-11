# Canvas: nested frames

Status: proposed (2026-12-10). Plan: `docs/plans/canvas-nested-frames.md`. Extends ADR 0042 and ADR 0043; replaces the rule "Frames do not nest" (ADR 0042) and "The frame tool is off in a subcanvas" (ADR 0043).

ADR 0042 keeps frames flat: a frame cannot be in a frame. This was a scope cut, not a design limit. Users sort big boards into areas inside areas: "App" holds "Auth" and "Billing". Today "Auth" only overlaps "App". It does not move with it, and it does not go into the subcanvas when "App" is turned into one.

**Decision:** a frame can have a `frameId`, so frames form a tree. The rules of ADR 0042 apply at each level. A subcanvas can hold frames. A subcanvas cannot hold a subcanvas: subcanvases stay one level (ADR 0043).

Example: the frame "App" holds the frame "Auth", which holds three shapes. The user moves "App": "Auth" and the shapes move with it. The user turns "App" into a subcanvas and opens it: the window shows "Auth" as a frame with its three shapes. The user draws a new frame in the window: it is in "App".

## Terms

- The **parent** of an element is the frame its `frameId` names. The **ancestors** are the parent, its parent, and so on. The **descendants** of a frame are its members, their members, and so on.

## Data

- `frameId?` on any element but a pin, frames included. An id that names no frame reads as none (as before).
- A `frameId` that is part of a cycle reads as none, for every frame in the cycle. Example: A has `frameId` B, B has `frameId` A. Both read as top-level frames. Ops do not make cycles: an op that puts a frame in itself or in one of its descendants is an error for the Agent and is not offered by the View.
- No depth limit.
- No format change. The Canvas Document stays version 1. Old files open unchanged: no frame in them has a `frameId`. An older build ignores `frameId` on a frame (its `framable` excludes frames), so the inner frame shows as a top-level frame. A frame folded into a subcanvas shows on an older build at its board place. Nothing is lost.

## Rules (`doc/frames.ts`, shared by the View and the Agent)

- Membership follows the place, at the deepest level. A new or moved element joins the deepest open frame its center is in (`frameAt` picks the deepest, then the topmost). A new or moved frame joins the deepest open frame that holds all of it, never itself or a descendant. So a frame drawn around another frame does not go inside it.
- A new or resized frame takes what lies wholly inside it and has the same parent as it: elements and frames (`captureOps`). It lets go of members whose center left it; they go to its parent. Members of a collapsed frame do not change.
- The `move` op on a frame moves all its descendants.
- Delete, as in ADR 0042, at every level. The user's Delete removes the frame and all its descendants (`withMembers` walks the tree). "Remove frame (keep content)" in the menu removes only the frame. Its members go to its parent frame, or to no frame when it has none. The `delete` op (what the Agent uses, and what "Remove frame" runs) does the same: members go to the parent. Undo restores `frameId`.
- Copy and duplicate of a frame take all descendants. Copies point to the copied frames.
- `wrapOps` (⌘⌥F) can wrap frames. The new frame takes the parent of the wrapped elements when they all share one, else none.
- "Turn into subcanvas" folds all descendants, inner frames included. It is offered only for a frame with no collapsed ancestor and no collapsed descendant. "Turn back into frame" (`expandOps`) moves all descendants, so inner frames keep their places relative to their members.

## On the board and in the subcanvas window

- Frames still draw behind every non-frame element. Among frames, a parent draws behind its children: the z-index offset adds the depth (`flow.ts`).
- Members of an open frame are clipped to the box all their open ancestors share.
- The frame tool and ⌘⌥F work in the subcanvas window. A new frame there joins the subcanvas, or the deepest open frame its center is in.
- Everything else about the window (ADR 0043) stays: one level, one bar, one camera per subcanvas.

## Agent

- `canvas_get` gives a frame its `frameId` (parent), when it has one.
- `canvas_edit` can set and unset `frameId` on a frame. A `frameId` that would make a cycle is an error. A frame create is allowed with `in`. A collapse of a frame inside a subcanvas, or of a frame that holds a subcanvas, is an error.
- `in` is unchanged: one level, local coordinates relative to the subcanvas's top-left corner.

## Not in this ADR

- A subcanvas inside a subcanvas.
- Drag items into a card or out of a window ("Move to board"): still a follow-up of ADR 0043.
