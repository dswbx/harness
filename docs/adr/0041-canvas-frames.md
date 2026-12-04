# Canvas: frames, collapsed frames and the frame overlay

Status: accepted (2026-12-04).

The board has Groups (ADR 0033 addendum, GLOSSARY "Group"), but no named area that holds elements, as tldraw and excalidraw have. Users want to sort a board into areas, move an area as one, and fold an area away when it is done, without losing it.

**Decision:** a new element type `frame` and a new optional field `frameId` on every element. A collapsed frame shows as a small card; a double-click opens it over the board in a window at the frame's own size.

Example: the user draws a frame around three shapes and names it "Login flow". The shapes get `frameId` of the frame. Moving the frame moves them. Collapsed, the board shows a 240 px card with the name, "3" and a small map of the shapes; a double-click opens a window of 640 × 420 px at 100% where the user moves a shape and edits a note.

## Data

- `frame`: `name`, `collapsed?`. `w` × `h` is always the open size. A collapsed frame's box (`boxOf`, `liveBox`) is its card: 240 px wide, the open ratio, 96 to 240 px high (`collapsedSize`).
- `frameId?` on any element but a frame or a pin. Frames do not nest. An id that names no frame reads as none. We use `frameId`, not `frame`: note and html elements already have `frame` (`card` or `none`).
- The Canvas Document stays version 1: both fields are optional. Older files load as they are (fixture `v1-frames.json` covers the new format). An older build shows a frame as an unknown-type placeholder and keeps `frameId` (unknown fields are kept).

## Rules (`doc/frames.ts`, shared by the View and the Agent)

- Membership follows the place. A new or moved element joins the open frame its center is in (`placeCreates`, `refitOps`). A new or resized frame takes what lies wholly inside it and lets go of members whose center left it (`captureOps`). Members of a collapsed frame do not change.
- The `move` op on a frame moves its members (`ops.ts`), so undo and the Agent agree with the View.
- The `delete` op of a frame keeps its members, in no frame (undo restores `frameId`). The user's Delete removes the members too (`withMembers`), as in tldraw and excalidraw; the menu's "Remove frame (keep content)" uses the op alone.
- Copy and duplicate of a frame take its members; copies point to the copied frame (`fromClipboard`).

## On the board

- Frames draw behind every other element (a z-index offset in `flow.ts`, no reorder). A collapsed frame's card is drawn in its normal place.
- Members of an open frame are clipped to it (`clip-path`), except while selected, so their handles stay visible.
- Only the name and the edge of an open frame take the pointer: a press inside starts a marquee. A marquee picks a frame only when it holds the whole frame.
- Members of a collapsed frame are not drawn. Arrows to them end at the card, and pins on them sit on the card (`Fold` in `geometry.ts`, `anchorBox`). An arrow between two hidden members of the same frame is not drawn. An arrow member with an end bound to an element outside the frame stays drawn, to the card.
- Hit tests (arrow ends, side chats) try every other element before frames, as frames are drawn behind. Hidden members leave the selection.

## The frame overlay

- A double-click on a card (or the menu's Open) sets `ui.openFrame`. `FrameOverlay` shows the frame itself over the board (no window around it) at its `w` × `h` at 100% (smaller when the board is), with a second React Flow of the members only (`toFlow` `only`). The camera is fixed on the frame: no pan or zoom inside.
- The same `Board` drives both: selection, the style panel, undo, the element menu and keys work in the overlay. New elements made while it is open (a copy, a paste, an insert) go in the frame, moved into its box when they would land outside it. Arrow ends bind only to its members. Wrap in frame is off.
- A drag on the bar above the frame (name, size, buttons) moves it. Its place is not stored: it opens centered.
- The 4 edges and 4 corners resize the frame itself (`board.resizeFrame`, one undo step). The frame keeps its place on the board, so its card does not move: a move of the left or top edge moves the members by the same amount, and they stay where they were on screen. Membership does not change.
- Escape, the close button, or a press on the board outside closes it. "Expand on board" opens the frame on the board.
- The drawing tools work in the overlay as on the board (`useBoardGestures` with `fold` `{ open: id }`): shapes, text (also a double-click), arrows, lines and braces. Dropped files and links (`useBoardDrop`) land where they are dropped. All of these go in the frame. The frame tool (no nesting) and the area side chat (its area would be hidden on the board) are off while the overlay is open. A ⌘-double-click side chat needs a member under the pointer, and closes the overlay: the side chat shows on the frame's card.
- Layers: the overlay is drawn inside the board (a portal into a slot, so the board's own handlers do not get its events), over side chat pins (z-10), under the toolbar, style panel and zoom row (z-12), the Master Chat (z-20), side chat cards and the Finder (z-30). A drawing tool does not carry over: Escape drops it before it closes the overlay, and the press outside that closes it does nothing else.

## Agent

`canvas_get` gives a frame's `name`, `members` (a count) and, when collapsed, `collapsed` and `card` (its size). `canvas_edit` creates frames (`type: "frame"`), sets `frameId`, and updates `name` and `collapsed`; the same membership rules apply. `canvas_view` draws open frames and cards.
