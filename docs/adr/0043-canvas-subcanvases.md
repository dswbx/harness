# Canvas: subcanvases

Status: accepted (2026-12-07).

ADR 0042 folds a frame into a card. Its overlay shows the frame at its own size with a fixed camera, so the user cannot pan or zoom inside it, and the Agent has no way to work in it. Users want a folded area to be a space of its own: open it, pan and zoom as on the board, and keep working.

**Decision:** a collapsed frame is a Subcanvas. It needs no new data. A double-click opens it in a fixed-size window with its own camera, and the Agent works in it with an `in` parameter.

Example: the frame "Login flow" holds three shapes. The user picks "Turn into subcanvas" in its menu. The board shows a 240 px card with the name, "3" and a map of the shapes. The user presses the card's button. A window opens over the board with a dot grid. The user zooms out, pans, and adds a note. The camera is saved. The Agent reads the same space with `canvas_get` and `in: "<frame id>"`, where the top-left corner of the frame is (0, 0).

## Data

- No format change. The Canvas Document stays version 1. A subcanvas is a frame with `collapsed: true`. Its members keep `frameId` and their board `x` and `y`. Old files open unchanged (fixture `v1-frames.json` has a collapsed frame).
- Moving the card moves its members (the `move` op, ADR 0042). So the origin of the subcanvas, `(frame.x, frame.y)`, is stable. A local point is its board point minus the origin.
- "Turn into subcanvas" sets `collapsed`. "Turn back into frame" (`expandOps` in `doc/frames.ts`) moves the members so their box starts 40 px (`SUBCANVAS_PAD`) inside the top-left corner of the card's place. It sets the frame to that box plus 40 px on each side, and unsets `collapsed`. It is one undo step. It does not capture other elements: a big frame can cover board items, but they do not join it. An empty subcanvas only loses `collapsed`. "Remove frame (keep content)" and the Agent's `delete` of a subcanvas run `expandOps` first, so the members land at the card, not at their far places in the infinite space. The Agent's `update` of a subcanvas's `x` or `y` is a `move`: its members go with the card.
- Both commands are in the element menu only, and only on the card. The window has no button for them, so a press cannot undo the fold by accident. The collapse button on the frame label is gone.

## Rules (`doc/frames.ts`, shared by the View and the Agent)

- `subcanvasBounds(doc, id)`: the box around the members. `mapBox` adds 24 px and falls back to the frame box when it is empty.
- `subcanvasDoc(doc, id)`: the members moved by `-(frame.x, frame.y)`. `canvas_get`, `canvas_view` and the static board run on it unchanged.
- One level only: a subcanvas cannot hold a subcanvas. It can hold frames (ADR 0044).
- The rest of ADR 0042 holds: members are hidden on the board, arrows and pins use the card (`Fold`), and delete and copy take the members.

## The card

It looks as in ADR 0042: name, member count and a map of all members. The map covers the subcanvas, not the frame box. The header button opens the subcanvas. A double-click and the menu's "Open subcanvas" do the same.

## The subcanvas window

- A box with fixed CSS insets (`SUBCANVAS_INSET` in `board/chrome.ts`): 40 px left and right, and clear of the toolbar, the bar and the zoom row. It follows the board when the board resizes. It leaves room for a side chat docked right. The user cannot resize or drag it.
- Inside: a second React Flow of the members, with a dot grid and the board's pan and zoom gestures. The window has the board's border and shadow.
- A scrim (`bg-black/40`) covers the board. A press on it closes the window. It stops wheel events, drag-over and drops, so the board behind does not change.
- The bar above the window (32 px) shows Board, the frame icon, the name and the member count. The Board crumb and a close button next to the name close the window. Escape closes it too.
- The same `Board` drives both views: selection, style panel, undo, menus and keys work inside. New elements (a copy, a paste, an insert, a drop) go in the subcanvas. They move to the middle of the view when their center is off screen. Arrow ends bind only to its members. The overlay draws its own group boxes and link toolbar. The board's copies hide.
- If the frame goes away or is turned back (undo, the Agent), the window closes.

## Camera

- Each subcanvas has its own camera. Key `harness.canvas.view.{session}#{frame}` (`cameraKey` in `board/camera.ts`), per session and webview, registered in `storageKeys.ts`.
- It is stored relative to the frame origin (`toFrameCamera`, `fromFrameCamera`). When the card moves, the view stays right. While the window is open, the viewport shifts when `frame.x` or `frame.y` changes.
- The first open, with nothing saved, fits the members (`FIT_PADDING`, zoom at most 1). So does an open whose saved view shows none of them (they moved since, for example turned back into a frame and into a subcanvas again).
- `Board` keeps a camera registry: `pushCamera(target)` and `camera()`. A `CameraTarget` has `center`, `visible`, `fit`, `zoom100` and `reveal`. The board registers its own. The open subcanvas pushes its own on top. The zoom row, the minimap, Shift+1, Shift+0, paste and insert use `camera()`, so they act on the subcanvas while it is open. The window renders its own zoom row and minimap into slots of the board's bottom-right row. The board hides its own.
- The Finder opens a folded member in its subcanvas and reveals it there. A board element closes the window first.

## Agent

- `canvas_get`, `canvas_view` and `canvas_edit` take an optional `in`: the id of a collapsed frame. The call then works in its local coordinates. `canvas_edit` converts x, y and arrow points to board coordinates. New elements get `frameId` of the subcanvas. A frame create is an error (ADR 0044 allows it). Ops reach only its members and the refs of the same call.
- Without `in`, folded members are hidden, as on the board. They are not in elements, totals or bounds. A folded id goes to `missing` in `inSubcanvas`. A collapsed frame has `subcanvas: true`, with `collapsed`, `members` and `card`.
- Errors point to `in`: an id of a folded member, a `frameId` that names a subcanvas, or an `in` that names no collapsed frame.
- `update` with `collapsed: false` runs `expandOps`. The Agent and the user get the same result.
- A side chat uses the space of its anchor (`side/nearby.ts`). A pin on a member gets only its siblings, in local coordinates, with a note to use `in`. A pin on the board gets no folded members.
- Side chats work inside an open subcanvas: ⌘ + double-click and the side chat tool start one there, and the window stays open. A pin on a member is in the subcanvas by its element. A pin on a point or an area there stores the subcanvas in `frameId` (`makePin`, `anchorSpace` in `doc/pin.ts`); no format change, pins are still in no plain frame. "Turn into subcanvas" (`collapseOps`) gives that `frameId` to the point and area pins inside the frame, and moving the card and "Turn back into frame" carry them with the members. "Turn back into frame" makes the frame hold their spots too and takes their `frameId` away; the next "Turn into subcanvas" takes them again by place. A new side chat (its composer) belongs to the space it was started in: when another subcanvas opens or this one closes, by any path, it goes (`UiStore.set`).
- Closed, a subcanvas's pins sit on its card. Open, they draw in a layer over the window (`SideChats`), placed with the window's view (`Board.subView`, set by `FrameOverlay`). The Main Thread's chip names the open subcanvas when nothing is selected, and its file gives local coordinates and `in` (`doc/selection.ts`).

## Not in this ADR

- Nesting: a subcanvas cannot hold a subcanvas (frames: ADR 0044).
- Moving items in or out by drag (onto the card, or "Move to board"). This is a follow-up.
- Arrows across the edge stay drawn to the card. The Agent can see a bound id that is folded.
