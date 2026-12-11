# Nested frames plan

Status: proposed (2026-12-10). ADR 0044 (Canvas: nested frames). Scope: frames in frames, and frames in a subcanvas. No subcanvas in a subcanvas. Unresolved questions at the end use the suggested answers until decided.

**Directories:**
- `packages/frontend-canvas`: `doc/` (frames, ops, schema, fixtures), `board/` (flow, board, uiState, clipboard, menu), `view/` (Toolbar, useBoardGestures), `agent/` (edit, get, StaticBoard), `tools.ts`, `instructions.md`, `manifest.json` (generated).
- `packages/api/src/mock/fixtures/canvasMedium.ts`: one nested example.
- `docs/`: ADR 0042, ADR 0043 (notes that point to 0044), ADR 0044, GLOSSARY.

## Context

Facts from the code (2026-12-10, HEAD 19cec109):
- **Root rule:** `framable` (`doc/frames.ts:31`) excludes frames, so a frame never gets a `frameId`. Every membership helper filters through it.
- **Members keep board coordinates.** A subcanvas's local coordinates are board minus its own origin. Frames inside it need no new coordinate code.
- **Ops one level:** `move` carries direct members only and skips frames (`ops.ts:122-127`). `delete` unsets `frameId` of direct members (`ops.ts:160-169`). `withMembers` takes direct members only (`frames.ts:284`), so the user's Delete and copy of an outer frame would leave inner content behind.
- **Delete today:** the user's Delete removes members (`withMembers`). "Remove frame (keep content)" (`board.ts:1174`, `removeFrame`) runs the `delete` op alone, so members stay.
- **Rendering one level:** open frames all sit at `z - n` (`flow.ts:242`). Clip uses one parent box (`flow.ts:206-212`, `StaticBoard.tsx:452-456`).
- **Folding one level:** `foldedMembers` (`frames.ts:49`) folds direct members of a collapsed frame.
- **Blocks today:** frame tool off in a subcanvas (`uiState.ts:18`, `board.ts:268`, `Toolbar.tsx:85,114`), `canWrap` refuses in a subcanvas and refuses frames (`board.ts:1095`), `placeOps` gives frames no `frameId` (`board.ts:367`), the Agent's frame create with `in` is an error (`edit.ts:309`).
- **No tests** cover a frame inside a frame.

## Steps

Each step lands with its tests. Steps 1 and 2 are pure document code; the UI does not change until step 3 lifts the blocks.

### 1. Tree helpers (`doc/frames.ts`)

- `framable(e)`: all but pins. Add `isContent(e)` = framable and not a frame, for places that mean content only.
- `frameTree(doc)`: `{ parent, children, depth }` maps with the cycle rule (a `frameId` in a cycle reads as none). Memoized per `doc.elements` array (WeakMap). `frameOf` uses it.
- `ancestors(doc, id)`, `descendants(doc, id)` (z-order), `isInside(doc, id, frameId)`.
- `foldedMembers(doc, open)`: all descendants of a collapsed frame (not `open`) fold into it. Same `Map<id, frameId>` shape, so callers do not change. `foldedInto` and `staysIn` use ancestors (an arrow folds when both bound ends are under the subcanvas).
- `canCollapse(doc, id)`: no collapsed ancestor and no collapsed descendant.
- Tests: tree, cycle (A↔B both top-level), dangling id, folding of a frame inside a subcanvas.

### 2. Ops and rules (`doc/frames.ts`, `doc/ops.ts`, `board/clipboard.ts`)

- `move`: carry all descendants of moved frames, frames too.
- `delete` op: members of a deleted frame get its parent's `frameId`, or none. Inverse restores the old `frameId`. Same op for the Agent and "Remove frame (keep content)".
- `update` with `frameId`: OpError when it names the frame itself or a descendant.
- `withMembers`: all descendants. So the user's Delete removes everything below, and copy takes everything below.
- `captureOps`: take elements and frames wholly inside that have the same parent as the new frame. Members whose center left go to the parent.
- `frameAt`: the deepest open frame at `p`, ties by z-order, never `except` or a descendant of it. `frameByPlace`, `refitOps`, `placeCreates`: frames included.
- `wrapOps`: frames allowed. New frame takes the shared parent of the wrapped elements, else none.
- `expandOps`, `subcanvasBounds`, `subcanvasDoc`, `mapBox`: use descendants (via `foldedMembers`).
- Clipboard `reframe`: works once `withMembers` is deep. Test that a copied outer frame keeps the inner chain.
- Tests: move outer moves inner members; Delete outer removes all; Remove frame keeps content in the grandparent; copy outer; cycle refused; capture of a frame; collapse and expand with inner frames; v1 fixture unchanged. New fixture `v1-nested-frames.json`.

### 3. Board view (`board/flow.ts`, `agent/StaticBoard.tsx`, `board/board.ts`, `board/uiState.ts`, `view/Toolbar.tsx`, `board/menu.ts`)

- z-index: open frames ordered by depth below content: `z - n * (maxDepth + 1 - depth)`. Fix the cache key at `flow.ts:219`.
- Clip: intersection of all open ancestor boxes, frames included.
- StaticBoard: same order and clip.
- Lift the blocks: frame tool in a subcanvas (`inOverlay`), `canWrap` allows frames and works in a subcanvas, `placeOps` gives frames the subcanvas's `frameId` (or the deepest frame by place).
- Menu: "Turn into subcanvas" only when `canCollapse`.
- `fitFrame`, `selected()`: use descendants.

### 4. Agent (`agent/edit.ts`, `agent/get.ts`, `tools.ts`, `instructions.md`)

- Remove the frame create error with `in` (`edit.ts:309`).
- `frame` updatable fields: add `frameId`, with the cycle check.
- `frameTarget`: allow a frame as target, refuse cycles and collapsed targets (as today).
- Collapse: error unless `canCollapse`.
- `get.ts` `frameFields`: show `frameId` on frames.
- Text: `tools.ts:166-188,212`, `instructions.md:13`. Regenerate `manifest.json`.
- Tests: edit.test.ts (replace the "frames do not nest" assertion at :711), get.test.ts.

### 5. Docs and mock

- ADR 0042 line 14, ADR 0043 line 22: "Replaced by ADR 0044".
- GLOSSARY Frame: drop "Frames do not nest". Subcanvas: "holds frames, not subcanvases".
- `schema.ts:52-55` comment.
- `canvasMedium.ts`: one frame inside a frame.

### 6. Check

- `bun test` in `packages/frontend-canvas` and `packages/api`, typecheck, lint.
- Mock app in the browser: draw a frame in a frame, move the outer one, Delete the outer one, undo, "Remove frame (keep content)" on the inner one, wrap a frame with ⌘⌥F, turn the outer one into a subcanvas, draw a frame in the window, copy and paste the outer frame, Agent `canvas_edit` with a nested frame.

## Unresolved questions

1. Card count on a subcanvas: direct members only, or all content below? Suggest: all content below (inner frames not counted).
2. Collapse a frame that is inside an open frame (a card inside a frame on the board)? Suggest: yes. Then the outer frame cannot become a subcanvas until the inner one is expanded.
3. Add a nested example to `canvasMedium.ts`? Suggest: yes.
