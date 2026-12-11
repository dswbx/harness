# Canvas: frames, collapsed frames and the frame overlay

Status: accepted (2026-12-04). The frame overlay is replaced by subcanvases (ADR 0043).

Nesting: ADR 0044.

The board has Groups (ADR 0033 addendum, GLOSSARY "Group"), but no named area that holds elements, as tldraw and excalidraw have. Users want to sort a board into areas, move an area as one, and fold an area away when it is done, without losing it.

**Decision:** a new element type `frame` and a new optional field `frameId` on every element. A collapsed frame shows as a small card; a double-click opens it over the board (ADR 0043: a subcanvas).

Example: the user draws a frame around three shapes and names it "Login flow". The shapes get `frameId` of the frame. Moving the frame moves them. Collapsed, the board shows a 240 px card with the name, "3" and a small map of the shapes; a double-click opens a window where the user moves a shape and edits a note.

## Data

- `frame`: `name`, `collapsed?`. `w` × `h` is always the open size. A collapsed frame's box (`boxOf`, `liveBox`) is its card: 240 px wide, the open ratio, 96 to 240 px high (`collapsedSize`).
- `frameId?` on any element but a frame or a pin. Frames nest (ADR 0044). An id that names no frame reads as none. We use `frameId`, not `frame`: note and html elements already have `frame` (`card` or `none`).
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

Replaced by ADR 0043. A collapsed frame is a subcanvas: it opens in a fixed-size window with its own pannable camera. The collapse button on the frame label and the resizable overlay are gone.

## Agent

`canvas_get` gives a frame's `name`, `members` (a count) and, when collapsed, `collapsed` and `card` (its size). `canvas_edit` creates frames (`type: "frame"`), sets `frameId`, and updates `name` and `collapsed`; the same membership rules apply. `canvas_view` draws open frames and cards.
