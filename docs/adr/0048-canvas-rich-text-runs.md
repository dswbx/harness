# Canvas rich text: plain text stays the truth, runs on top

Status: accepted (2026-12-12).

Text on the canvas board was a plain string: `text` of a text Element, `label` of shapes, arrows, braces and icons. Users want parts of a text bold, italic, underlined, struck through or a different size. The same string is read by search (Finder, Search Index), selection attachments, receipts, link detection and `canvas_get`, and the app is published: boards written by one build are opened by older and newer ones (ADR 0039, ADR 0021).

**Decision:** the plain field stays the truth, and an optional `runs` array sits on top of it.

1. **`runs` cut the plain field into Runs.** Each Run is `text` (non-empty) plus optional `bold`, `italic`, `underline`, `strike` (only `true` is written) and `size` (`s|m|l|xl`, the `FONT` presets; absent: the Element's own size). It applies to `text`, `rect`, `ellipse`, `arrow`, `brace` and `icon`. Not to Frame names, link chips or task cards. The Canvas Document stays version 1: the field is additive.
2. **Mismatch rule.** `runs` count only when their texts joined equal the plain field exactly. Otherwise they are ignored (plain text is drawn) but kept in the file. `runsOf(el)` in `doc/runs.ts` is the one reader; the View, the static board image and `canvas_get` all go through it.
3. **An older build wins safely.** It keeps fields it does not know and edits only `label` or `text`. After such an edit the texts no longer match, so the new build shows the new text without formatting: never stale or wrong text. Data an older build wrote has no `runs` and loads unchanged.
4. **Writes normalize.** `normalizeRuns` merges neighbors with equal marks, drops empty runs and false marks, and drops `runs` when no Run has a mark, so plain text stays plain. The plain-text editor and a `canvas_edit` of only the plain field remove `runs`.
5. **Element-wide styles stay.** `weight`, `fontSize`, `style.size` and `align` are unchanged; a mark adds to them. There is no "unbold" mark. For a `text` Element bold has one source at a time: all text bold is `weight: "bold"` with no Run `bold`; otherwise `weight: "normal"` and the Runs carry `bold` (`textBoldPatch`).
6. **The Agent sees it** (ADR 0039). `canvas_get` gives `runs` only while valid. `canvas_edit` create and update accept `runs`: alone, they set the plain field to their joined text; both given and different is an error.

**Why not Markdown in the string.** `**` would show literally in older builds, collide with users typing `*` and `_`, would also reach search and every plain reader, and has no size or underline. **Why not runs only.** Every plain reader would have to learn runs, and an older build's edit of `label` would leave runs that win over the new text.

Notes stay Markdown: prose, lists and headings belong there.
