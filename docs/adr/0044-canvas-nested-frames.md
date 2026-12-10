# Canvas: nested frames and nested subcanvases

Status: proposed (2026-12-10). Plan: `docs/plans/canvas-nested-frames.md`. Extends ADR 0042 and ADR 0043; replaces their "Frames do not nest" and "One level only" rules.

ADR 0042 and ADR 0043 keep frames flat: a frame cannot be in a frame, and the frame tool is off in a subcanvas. This was a scope cut, not a design limit (ADR 0043, "Not in this ADR"). Users sort big boards into areas inside areas: "App" holds "Auth" and "Billing", and "Auth" holds "Login flow". Today the inner frames only overlap the outer one. They do not move with it, and they cannot go into its subcanvas.

**Decision:** a frame can have a `frameId`, so frames form a tree. Every rule of ADR 0042 and ADR 0043 applies at each level. A subcanvas can hold frames and subcanvases. A subcanvas inside a subcanvas opens in its window, one level deeper.

Example: the frame "App" holds the frame "Auth", which holds three shapes. The user moves "App": "Auth" and the shapes move with it. The user turns "Auth" into a subcanvas: "App" now shows the "Auth" card. The user turns "App" into a subcanvas and opens it: the window shows the "Auth" card. The user opens the card: the window shows "Auth", and the bar reads Board › App › Auth.

## Terms

- The **parent** of an element is the frame its `frameId` names. The **ancestors** are the parent, its parent, and so on. The **descendants** of a frame are its members, their members, and so on.
- The **space** of an element is its nearest collapsed ancestor, or the board when it has none. The board and each subcanvas show the elements whose space they are. A collapsed frame is a card in its own space and a space for its descendants.

## Data

- `frameId?` on any element but a pin, frames included. An id that names no frame reads as none (as before).
- A `frameId` that is part of a cycle reads as none, for every frame in the cycle. Example: A has `frameId` B, B has `frameId` A. Both read as top-level frames. Ops do not make cycles: an op that would put a frame in itself or in one of its descendants is an error for the Agent and is not offered by the View.
- No depth limit in the data. The View truncates the bar after four crumbs.
- No format change. The Canvas Document stays version 1. Old files open unchanged: no frame in them has a `frameId`. An older build ignores `frameId` on a frame (its `framable` excludes frames), so the inner frame shows as a top-level frame. Members of a collapsed inner frame that is in a collapsed outer frame show on an older build at their board places. Members keep board coordinates, so nothing is lost.

## Rules (`doc/frames.ts`, shared by the View and the Agent)

- Membership follows the place, at the deepest level. A new or moved element joins the deepest open frame its center is in (`frameAt` picks the deepest, then the topmost). A frame is an element here: a new or moved frame joins the deepest open frame its center is in, and never itself or a descendant.
- A new or resized frame takes what lies wholly inside it and has the same parent as it: elements and frames (`captureOps`). It lets go of members whose center left it; they go to its parent. Members of a collapsed frame do not change.
- The `move` op on a frame moves all its descendants.
- The `delete` op of a frame gives its members to its parent (not to none). Undo restores `frameId`. The user's Delete removes all descendants (`withMembers` walks the tree). "Remove frame (keep content)" keeps them, in the parent.
- Copy and duplicate of a frame take all descendants. Copies point to the copied frames (`fromClipboard` maps every `frameId` in the set).
- `wrapOps` (⌘⌥F) can wrap frames. The new frame takes the parent of the wrapped elements when they all share one, else none.
- "Turn into subcanvas" folds all descendants. "Turn back into frame" (`expandOps`) moves all descendants, so inner frames keep their places relative to their members.

## On the board and in a window

- Frames still draw behind every non-frame element. Among frames, a parent draws behind its children: the z-index offset adds the depth (`flow.ts`).
- Members of an open frame are clipped to the box all their open ancestors share, up to their space.
- A space shows its elements: those whose space it is. Elements under a collapsed frame inside it are not drawn; arrows and pins to them use the nearest card in that space (`Fold`, `anchorBox`).
- An arrow folds with a subcanvas when both bound ends are in that subcanvas or deeper. Else it stays drawn in the outer space, to the card (as ADR 0042).
- The frame tool works in a subcanvas.

## The subcanvas window

- One window at a time. Opening a card inside the window shows that subcanvas in the same window. The bar shows a crumb per level: Board › App › Auth. A crumb opens that level; Board closes the window. Escape goes up one level.
- Each subcanvas keeps its own camera (ADR 0043 keys). The camera registry pushes the new level and pops on the way up.
- If the open subcanvas or one of its ancestors goes away or is turned back, the window goes to the deepest level that still exists, or closes.
- The Finder opens the space of an element: the nested subcanvas, at its level.

## Agent

- `in` can name any subcanvas, at any depth. Local coordinates are relative to that frame's top-left corner, as before. Members keep board coordinates, so the conversion stays one subtraction.
- In a call with `in`, frame creates are allowed. `canvas_get` lists the elements of that space; a collapsed frame in it has `subcanvas: true`. Its own members are not listed; the Agent reads them with `in` set to it.
- `canvas_get` gives each frame its `frameId` (parent), when it has one. A `frameId` that would make a cycle is an error.
- A side chat on an element uses the element's space (`side/nearby.ts`). Point and area pins store the subcanvas they were made in, at any depth (`anchorSpace`).

## Not in this ADR

- Drag items into a card or out of a window ("Move to board"): still a follow-up of ADR 0043.
- A depth limit or a tree view of frames.
