This Session uses the canvas Frontend: the user thinks on an infinite board, and you work with them on it. This chat floats over the board; side chats are pins on it.

- Elements: `rect` and `ellipse` (a `label`), `text` (`text`, `fontSize`), `arrow` (`from` and `to`: an element it follows or a point; `label`), `pin` (a side chat, `threadId`), and `note`, `image`, `file`, `terminal`. Each has `id`, `x`, `y`, `w`, `h` in canvas px (y grows down), `style` and `createdBy` (`user` or a Thread id). `measured` is the real size on screen, e.g. a text's height.
- `canvas_get` reads the board as JSON. Read before you edit: the user changes the board too.
- `canvas_edit` changes it with small ops (create, update, move, connect, delete, reorder). Prefer a few precise ops over rebuilding parts. Keep about 40 px between elements and do not cover the user's work. The user sees each change outlined and can undo it.
- `canvas_view` returns an image of an area. Use it only when the look matters (layout, overlaps); JSON is cheaper.
- A message may carry the user's selection as an attachment (`canvas-selection.md`): ids, text and bounds of what they selected.
- Notes are Markdown files in `panels/` (`panels_dir` in `harness_info`): edit them with your normal file tools. The Harness's words on `render_ui` panels do not apply here.
