# Canvas comments plan

Status: accepted (2026-12-14). ADR 0049 (Canvas comments) and the glossary entry **Comment** come with it.

Working in: `packages/frontend-canvas/src` (paths below are relative to it), `packages/api/src/platform/storageKeys.ts`, `GLOSSARY.md`, `docs/adr/`, `docs/plans/`.

Design: https://claude.ai/artifact/61xxgMKWH8ftKvUppZxhdk

## Context

Users want manual notes on the board: plain-text comment threads, placed on an Element, a point or an area. Like Pins, but no Agent and no Side Thread. The Agent can read them (so "fix the open comments" works) but not write them. An old `canvas.json` must still load (the app is published).

## 1. Schema (`doc/schema.ts`)

- New Element `comment`: `{...base, type: "comment", anchor, messages: [{id, text (min 1), at, edited?}] (min 1), resolved: boolean}`. Lift the Pin anchor union into a shared `anchor` const. Export `CommentElement`, `CommentMessage`. Add to `ELEMENT_SCHEMAS`.
- The document stays `version: 1`. Additive: old builds keep unknown types (`isUnknownElement`) and draw a placeholder at the 24x24 marker box.
- **Detached is computed**: an Element anchor whose id is gone. In `doc/ops.ts` `delete`, Comments keep their Element anchor (Pins become a point today). Patch the Comment `x/y` (and `frameId` in a subcanvas) to the last top-right spot. Undo re-links for free.

## 2. Helpers

- `doc/pin.ts`: `type Anchored = PinElement | CommentElement`, `isMarker(e)`. Widen `pinSpace`, `pinSpot`, `pinBox`.
- New `doc/comment.ts`: `makeComment` (copy of `makePin`), `isDetached`, op builders `replyOps`, `editMessageOps`, `deleteMessageOps` (last message deletes the Element), `resolveOps`, `commentLabel` (reuses `anchorLabel` from `side/nearby.ts`).
- Replace `type === "pin"` checks with `isMarker` across `doc/` (geometry, frames, ops, arrange, groups, selection), `board/` (clipboard: do not copy; flow: no React Flow node; board.ts), `side/nearby.ts` and `elements/FrameNode.tsx`.

## 3. Undo

`board.apply(ops, {undoKey})` (`board/board.ts`). The first post is one `create` with `newGestureKey("comment")`, like `side/PinComposer.tsx`. Each reply, edit, delete or resolve is one `update` and one undo step.

## 4. Board state, tools, keys

- `board/uiState.ts`: `Tool` gets `"comment"`. `SideOpen` gets `commentDraft` and `comment` (one card at a time with side chats and the task panel). New `comments` panel flag and `revealComment`.
- `board/board.ts`, beside `startSideChat`: `startComment`, `commentOnSelection`, `openComment`, `postComment`, `toggleComments`. The comments panel and the Finder are open one at a time.
- `view/useBoardGestures.tsx`: the `comment` tool uses the same click, drag and area logic as `area`.
- Keys: `board/keys.ts` TOOL_KEYS `c: "comment"`, `s: "area"`. `view/Toolbar.tsx`: side chat becomes S, add Comment (C, lucide `MessageSquare`).
- `view/menu.ts`: a "Comment" entry in group `chat`.

## 5. View (new `comments/`)

- `CommentLayer.tsx`, mounted in `view/Chats.tsx` beside `SideChats`: white bubble markers with a count, and the open card. Reuse `stackRanks`, `DOT_ZOOM`, `pinSize` (`side/pinState.ts`) and the Pin screen and subcanvas mapping. Move `cardPlace` and `ChatCard` from `side/SideChats.tsx` to `side/card.ts` (shared). Resolved Comments are hidden unless `revealComment`.
- `CommentThread.tsx`: header (`commentLabel`, Resolve), messages with time and an edit/delete menu (`@harness/ui` DropdownMenu), a textarea (Enter posts, Shift+Enter adds a line, Esc cancels). The draft variant is the composer. Text is selectable (ADR 0038). Layout slots stay fixed (ADR 0046).
- `CommentsPanel.tsx` and `CommentsButton` (open count) in `view/BoardView.tsx` beside the Finder, same styles. Search and an Open/Resolved/All filter via `storedValue`; key `harness.canvas.comments.{session}` in `storageKeys.ts` (and the list in `storage.test.ts`). A row click uses the Finder's `go` logic, extracted to `board/goTo.ts`, then `openComment`.
- `comments/search.ts`: pure `commentList(doc, filter, query)`.
- Finder: add `comment` to `TYPE_NAME` and `ICON`, but keep Comments out of `finderList`.

## 6. Agent (read-only)

- `agent/get.ts`: list Comments with the live box, `messages`, `resolved`, `detached`.
- `agent/StaticBoard.tsx`: draw open markers in `canvas_view`.
- `agent/edit.ts`: create is not possible (not in the `tools.ts` enum). Update is refused. Delete and move fail with "a comment is the user's".
- `instructions.md`: one line: Comments are readable, not writable.
- ADR `docs/adr/0049-canvas-comments.md`; linked from ADR 0039 under Exceptions.

## 7. Docs

- `GLOSSARY.md`: new **Comment** entry (_Avoid_: annotation, pin, side chat). "comment" leaves the Pin _Avoid_ line. Comment joins the Element list.
- `docs/plans/canvas-frontend.md`: the side chat key changes from C to S.

## Not in v1

Turn a Comment into a side chat. Re-anchor a marker (drag moves a point or area Comment, it does not attach it to an element). An author field.

## Verification

- Tests (vitest, next to source):
  - `doc/comment.test.ts`: make; message ops; deleting the anchor gives detached at the right spot; undo re-links; deleting the last message removes the Comment; moves with its Frame; joins a subcanvas.
  - Fixture `doc/fixtures/v1-comments.json` and a parse test, including a dangling anchor.
  - `board/keys.test.tsx` (C, S), `agent/get.test.ts`, `agent/edit.test.ts` (refusals), `comments/search.test.ts`, `comments/CommentThread.test.tsx` (dom), `board/clipboard.test.ts`.
- Run `bun install`, the package tests, typecheck and Biome.
- Run the app, open a canvas Session: place each anchor type, reply, edit, resolve, delete an Element and undo, open the panel and jump, ask the Agent "list open comments".

## Decisions (were open questions)

1. The Agent does not delete Comments (Pins stay deletable). Noted in ADR 0049.
2. The comments panel and the Finder are not open together (same dock).
3. `canvas_view` shows open markers only.
4. A resolved Comment opened from the panel shows on the board until its card closes.
