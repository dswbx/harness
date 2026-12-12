# Canvas rich text plan

Working in: `packages/frontend-canvas` (`doc/schema.ts`, new `doc/runs.ts`, `elements/EditableText.tsx` → rich editor, `elements/nodes.tsx`, `BoxLabel.tsx`, `ArrowEdge.tsx`, `agent/StaticBoard.tsx`, `agent/edit.ts`, `agent/get.ts`, `board/clipboard.ts`, `view/StylePanel.tsx`, new `view/FormatBar.tsx`, `instructions.md`, `manifest.json`), `packages/api/src/shortcuts/catalog.ts` (format keys), `docs/adr` (new ADR 0048), `GLOSSARY.md` (Run).

Design: [Canvas rich text](https://claude.ai/artifact/U8kPqQGjasdLVv2pN6tHpj) (private artifact).

## Context

Today every text on the board is a plain string: `text` element (`text`, element-wide `fontSize`, `weight`, `align`), shape labels (`rect`/`ellipse` `label`, size from `style.size`), arrow, brace and icon labels. All are edited by one component, `EditableText` (`contentEditable="plaintext-only"`). Goal: parts of a text can be bold, italic, underline, strikethrough, and a different size. Same for labels inside shapes. Notes stay Markdown (prose, lists, headings belong there).

## 1. Model: plain text stays, runs on top

Every element keeps its plain string (`text` or `label`). New optional field `runs`, the same text cut into styled pieces:

```json
{
   "type": "rect",
   "label": "Auth service v2",
   "runs": [{ "text": "Auth service " }, { "text": "v2", "bold": true, "size": "s" }]
}
```

- Run: `text` (non-empty), optional `bold`, `italic`, `underline`, `strike` (true only), `size` (`s|m|l|xl`, the `FONT` presets; absent = the element's size).
- One `runs` per element: it styles that element's one text field (`text` for `text`, `label` for the rest). Applies to `text`, `rect`, `ellipse`, `arrow`, `brace`, `icon`. Not `frame` names, link chips, task cards.
- Rule: `runs` counts only when its texts joined equal the plain field exactly. Else it is ignored (plain text drawn). `runsOf(el)` in `doc/runs.ts` is the one reader; everything else goes through it.
- Why plain + runs, not Markdown in the string or runs only:
  - Older builds keep unknown fields (`runs`) but edit only `label`/`text`. The mismatch rule means an old-build edit wins: text right, formatting dropped, never stale or wrong text. Data an old build wrote loads unchanged (no `runs`).
  - Search (Finder, Search Index), selection attachment, receipts, link detection, `canvas_get` keep reading plain strings: no change there.
  - Markdown syntax in the string would show literal `**` in old builds, fight users typing `*`, and has no size.
- Writes normalize (`normalizeRuns`): merge neighbors with equal marks, drop empty runs, drop `runs` entirely when no run has a mark (plain text stays plain, documents stay small). `false` marks are never written.
- Element-wide styles stay as they are (`weight`, `fontSize`, `style.size`, `align`). A run's mark adds to them; `weight: "bold"` plus a run without `bold` stays bold (no "unbold" mark in v1, see questions).

## 2. Rendering

- `RichText` (new, in `elements/`): renders `runsOf(el)` as `<span>`s (`font-weight`, `font-style`, `text-decoration-line: underline line-through`, `font-size` from `FONT[size]`), else the plain string. Line breaks stay `\n` with `white-space: pre`/`pre-wrap` as today.
- Line height: `LEADING` relative per span, so a line with a large run grows. Text element `minHeight` and the Agent's `textHeight` estimate (`agent/edit.ts`) use the largest size per line.
- Used by `TextNode`, `GeoNode`, `BoxLabel`, `ArrowEdge` label, and `agent/StaticBoard.tsx` (so `canvas_view` images show the formatting).
- `measured` keeps working: the View measures the DOM as now.

## 3. Editing

Replace `EditableText` with a rich editor on Lexical (already a dependency of `@harness/frontend-kit`, used by `MarkdownEditor`/`PromptEditor`; add `lexical` + `@lexical/react` to `frontend-canvas/package.json`).

- Only the element being edited mounts a Lexical editor (one at a time); all others render `RichText`. Board performance unchanged.
- Lexical text format bits map 1:1 to bold, italic, underline, strikethrough. Size: a text node style `font-size` from the preset, read back to the size key. Paragraphs ↔ `\n`. Plugins: plain paragraphs only (no lists, headings, links), history while editing.
- `runsToEditorState` / `editorStateToRuns`: pure, unit tested round-trip.
- Keep what `EditableText` does today: caret where the user double-clicked (`caretRangeFromPoint`), focus retry until React Flow shows the node, `nodrag nopan nowheel`, keys stop at the editor, Escape and ⌘Enter leave, empty text element deleted on leave.
- Each change calls `board.setText` with `{ [field]: plain, runs }` in one `update` op: one undo step per edit, as now.
- Paste into the editor: keeps bold, italic, underline, strikethrough from pasted HTML, drops everything else (fonts, colors, links, images).

## 4. Format controls

- Shortcuts while editing: ⌘B bold, ⌘I italic, ⌘U underline, ⌘⇧X strikethrough. Defined in `packages/api/src/shortcuts/catalog.ts` (new ids `canvas.format.bold` etc., never renamed), matched with `isShortcutEvent`, listed in Settings › Keyboard shortcuts. Size up/down: ⌘⇧. and ⌘⇧, (one preset step).
- Format bar (`view/FormatBar.tsx`): a small floating bar above the edited element while it has a non-empty text selection: B, I, U, S toggles (pressed = whole selection has it) and a size segmented control (S, M, L, XL; none pressed when mixed). shadcn `ToggleGroup` from `@harness/ui`, tooltips with `shortcut` key chips. Fixed size, no layout shift (ADR 0046). Positioned in screen space, follows camera.
- StylePanel, element selected (not editing): new "Text" row with B, I, U, S toggles applying to the whole text of every selected element that has text (sets or clears the mark on all runs). For `text` elements the existing Weight toggle becomes the B toggle (writes `weight`, clears `bold` on runs, so one source).
- Bold on a `text` element has one source at a time: the editor shows `weight: "bold"` as bold on every run. On save, all text bold → `weight: "bold"` and no run `bold`; else `weight: "normal"` and runs carry `bold`. So unbolding a word in a bold text works without an "unbold" mark, and older builds still see a fully bold text as bold. Font size row unchanged (element size; runs with their own size keep it).
- Default style for new elements (`DEFAULT_STYLE`) unchanged: marks are per text, not a default.

## 5. Agent (ADR 0039)

- `canvas_get`: an element with valid runs gives `runs` next to its plain text (invalid runs left out).
- `canvas_edit` create/update accept `runs`. If only `runs` is given, the plain field is set to their joined text; if both are given and they differ, error. `update` of only the plain field drops `runs` (the Agent rewrote the text). Validation by the schema (run fields, sizes).
- `instructions.md`: one line: "`runs` styles parts of a text or label (`bold`, `italic`, `underline`, `strike`, `size`); their texts joined must equal it."
- Manifest regenerated (`scripts/gen-manifests.ts`).

## 6. Copy and paste (ADR 0040)

- Copying elements: internal clipboard keeps `runs` (it copies the element). External `text/plain` unchanged; add `text/html` with the spans for text and labels so pasting into other apps keeps marks.
- Pasting HTML onto the board (makes a `text` element): keeps the four marks as runs.

## Order

Each step its own PR; 1 first, 2 and 3 after it, 4 and 5 independent once 1 is in.

1. Model + render: schema `runs`, `doc/runs.ts` (`runsOf`, `normalizeRuns`, mismatch rule), `RichText` in all nodes and `StaticBoard`, `textHeight` per-line max. Tests: parse of an old v1 fixture (no `runs`), fixture with runs, mismatch ignored, normalize. ADR 0048 (plain text + runs, mismatch rule). Agent read/write path (section 5) in the same PR, per ADR 0039.
2. Rich editor (Lexical) replacing `EditableText`, shortcuts, round-trip tests.
3. Format bar + StylePanel Text row.
4. Clipboard HTML in and out.

## Verify

- `bun run typecheck`, `bun run test` (runs helpers, editor round-trip, agent edit/get with runs, old-fixture load, clipboard), `bun run check:generated` (manifest, shortcuts).
- Preview (`app-alt-port`): text element and rect label with mixed marks and sizes; double-click lands caret right; ⌘B/I/U/⇧X; format bar on selection; StylePanel whole-element toggles; undo/redo; zoom in/out (caret, bar position); copy/paste between elements and into another app; `canvas_view` image shows marks.
- Manual old-build check: open a board with runs in the current release, edit a label, reopen in new build: new text, no formatting, no error.

## Decisions (2026-12-12)

- Run sizes: presets `s|m|l|xl`.
- No color per run yet (later, same model).
- No unbold mark: bold on a `text` element is `weight` when all of it is bold, else runs (section 4).
- Floating format bar near the text, plus the StylePanel Text row.
- No inline code or links in runs.
- Lexical editor.
- All steps land on one branch, one commit per step.
