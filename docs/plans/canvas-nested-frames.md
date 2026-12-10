# Nested frames plan

Status: proposed (2026-12-10). ADR 0044 (Canvas: nested frames and nested subcanvases). Unresolved questions at the end use the suggested answers until decided.

**Directories:**
- `packages/frontend-canvas`: `doc/` (frames, ops, schema, pin, geometry, selection, fixtures), `board/` (flow, board, uiState, camera, clipboard), `view/` (FrameOverlay, Toolbar, useBoardGestures, useBoardKeys), `elements/FrameNode.tsx`, `side/` (nearby, SideChats), `agent/` (edit, get, area, StaticBoard), `finder/Finder.tsx`, `tools.ts`, `instructions.md`, `manifest.json` (generated).
- `packages/frontend-chat` or wherever `chat/MasterChat.tsx` lives: the subcanvas name in the chip.
- `packages/api/src/mock/fixtures/canvasMedium.ts`: one nested example.
- `docs/`: ADR 0042, ADR 0043 (notes that point to 0044), ADR 0044, GLOSSARY.

## Context

Facts from the code (2026-12-10, HEAD 19cec109):
- **Root rule:** `framable` (`doc/frames.ts:31`) excludes frames, so a frame never gets a `frameId`. Every membership helper filters through it.
- **Members keep board coordinates.** A subcanvas's local coordinates are board minus its own origin. This stays one subtraction at any depth: no cumulative offsets.
- **One open frame everywhere:** `uiState.openFrame: string | null`, `board.subView`, `board.openFocus`, `Fold = { open }` (`doc/geometry.ts:29`), the camera registry (`board.ts:1235`), `reveal` (`board.ts:1249`).
- **Ops one level:** `move` carries direct members only and skips frames (`ops.ts:122-127`). `delete` unsets `frameId` of direct members (`ops.ts:160-169`). `withMembers` takes direct members only (`frames.ts:284`), so delete and copy of an outer frame would leave inner content behind.
- **Rendering one level:** open frames all sit at `z - n` (`flow.ts:242`). Clip uses one parent box (`flow.ts:206-212`, `StaticBoard.tsx:452-456`).
- **Blocks today:** frame tool off in a subcanvas (`uiState.ts:18`, `board.ts:268`, `Toolbar.tsx:85,114`), `canWrap` refuses in a subcanvas (`board.ts:1095`), `placeOps` gives frames no `frameId` (`board.ts:367`), the Agent's frame create with `in` is an error (`edit.ts:309`).
- **No tests** cover a frame inside a frame.

## Steps

Each step lands with its tests. Steps 1 and 2 are pure document code; nothing in the UI changes until step 3 lifts the blocks.

### 1. Tree helpers (`doc/frames.ts`)
- `framable(e)`: all but pins. Add `isMember(e)` = framable and not a frame, for the places that mean "content only" (member count).
- `parentOf(doc, e)`: `frameOf` with the cycle rule (a `frameId` in a cycle reads as none). Build once per doc: `frameTree(doc)` returns `{ parent, children, depth }` maps, memoized on the `doc.elements` array (WeakMap).
- `ancestors(doc, e)`, `descendants(doc, id)` (depth first, z-order), `isInside(doc, id, frameId)`.
- `spaceOf(doc, e)`: nearest collapsed ancestor id, or null (board).
- `foldedMembers(doc, open)`: map each element hidden in view `open` to the card it shows as in that view: the outermost collapsed ancestor below `open`. Keep the `Map<id, frameId>` shape so callers do not change. `foldedInto` the same for one element. `staysIn` checks both arrow ends are under the same card.
- `frameAt(doc, p, except)`: the deepest open frame at `p` that is in view `open` (not under a collapsed frame), ties by z-order. Never `except` or a descendant of `except`.
- Tests: tree, cycle (A↔B both top-level), dangling id, `spaceOf`, `foldedMembers` with open = outer / inner / null.

### 2. Ops and rules (`doc/frames.ts`, `doc/ops.ts`, `board/clipboard.ts`)
- `move`: carry all descendants of moved frames, frames too (`ops.ts:122`).
- `delete`: members of a deleted frame get its parent's `frameId` (or none). Inverse restores the old `frameId`.
- `update` with `frameId`: OpError when it names itself or a descendant.
- `withMembers`: all descendants.
- `captureOps`: take elements and frames wholly inside that have the same parent as the new frame. Members whose center left go to the parent.
- `refitOps`, `frameByPlace`, `placeCreates`: frames included, deepest frame by center, never into self or a descendant.
- `wrapOps`: frames allowed; new frame takes the shared parent of the wrapped elements, else none.
- `expandOps`: move all descendants. `subcanvasBounds`, `subcanvasDoc`, `mapBox`: elements whose card in that view is the subcanvas (via `foldedMembers(doc, id)`), so an inner collapsed frame shows as its card.
- `collapseOps`: pins on points and areas inside go to the new subcanvas only when they are in the frame's own space now.
- Clipboard `reframe`: works once `withMembers` is deep; add a test that a copied outer frame keeps the inner chain.
- Tests: move outer moves inner members, delete outer keeps inner frame in grandparent, copy outer, cycle refused, capture of a frame, expand with nested content, v1 fixture unchanged. Add fixture `v1-nested-frames.json`.

### 3. Board view (`board/flow.ts`, `agent/StaticBoard.tsx`, `elements/FrameNode.tsx`)
- z-index: open frame at `z - n * (maxDepth + 1 - depth)` so parents draw behind children and all frames behind content. Fix the cache key at `flow.ts:219`.
- Clip: intersection of the boxes of all open ancestors up to the element's space, frames included.
- StaticBoard: same order and clip. Card member count: direct members (question 2).
- Lift the blocks: frame tool in a subcanvas, `canWrap`, `placeOps` gives frames the open subcanvas's `frameId`.

### 4. Nested subcanvas window (`board/board.ts`, `board/uiState.ts`, `view/FrameOverlay.tsx`, `board/camera.ts`, `finder/Finder.tsx`)
- `openFrame` stays one id: the deepest open subcanvas. The path comes from `ancestors` (collapsed ones only). No new UI state.
- Opening a card inside the window switches the window to it. The camera registry pops the old frame and pushes the new one. Camera keys and `toFrameCamera` stay as they are.
- Bar: Board › A › B crumbs, truncated after four. A crumb opens that level. Escape goes up one level (`useBoardKeys.ts:57`).
- When the open subcanvas or an ancestor goes away or expands: go to the deepest collapsed ancestor that still exists, or close.
- `reveal` and Finder: open `spaceOf(element)` instead of closing when `frameId` differs.
- `selected()`, `fitFrame`: use `foldedMembers(doc, openFrame)` and descendants.

### 5. Pins and side chats (`doc/pin.ts`, `side/nearby.ts`, `side/SideChats.tsx`, `doc/selection.ts`, `MasterChat.tsx`)
- `anchorBox`, `anchorSpace`, `makePin`: use `spaceOf`. A point pin in a nested subcanvas stores that subcanvas id.
- `nearby.ts`: `subcanvasDoc(doc, space)` already works per step 2; prompt text names the path.
- Chip text: "in Auth (App › Auth)".

### 6. Agent (`agent/edit.ts`, `agent/get.ts`, `agent/area.ts`, `tools.ts`, `instructions.md`)
- Remove the frame create error with `in` (`edit.ts:309`). A frame made with `in` gets `frameId` of the subcanvas, or the deepest open frame by place.
- `reach`: an id whose space is a deeper subcanvas fails with a hint that names that subcanvas id for `in`.
- `frameTarget`: allow a frame in the current space; refuse cycles and collapsed targets (as today).
- `update` of a frame's `frameId`: allowed, cycle check.
- `get.ts` `frameFields`: show `frameId` on frames. A collapsed frame inside `in` is a card with `subcanvas: true`.
- Text: `tools.ts:166-188,212`, `instructions.md:13`, `area.ts:17-21`, `selection.ts:143`, `nearby.ts:128`. Regenerate `manifest.json`.
- Tests: edit.test.ts (replace the "frames do not nest" assertion), get.test.ts nested `in`, answer.test.tsx.

### 7. Docs and mock
- ADR 0042 line 14 and ADR 0043 lines 22 and 58: "Replaced by ADR 0044".
- GLOSSARY Frame and Subcanvas: drop "Frames do not nest" and "One level only"; add Parent and Space if needed.
- `schema.ts:52-55` comment.
- `canvasMedium.ts`: one frame inside a frame and one nested subcanvas, for the mock app.

### 8. Check
- `bun test` in `packages/frontend-canvas` and `packages/api`, typecheck, lint.
- Mock app in the browser: draw a frame in a frame, move the outer one, collapse inner then outer, open both levels, crumbs, Escape, undo of each step, copy and paste the outer frame, Agent `canvas_edit` with nested `in`.

## Unresolved questions

1. Delete op of a frame: members go to parent or to none? Suggest: parent.
2. Card count: direct members or all content below? Suggest: direct members (frames count as one).
3. Depth limit? Suggest: none in data; crumbs truncate after four.
4. Window: one window that switches level, or stacked windows? Suggest: one window.
5. Old build shows nested collapsed content at far places. OK? Suggest: yes, nothing is lost.
6. Mock fixture: add nested example to `canvasMedium.ts`? Suggest: yes.
