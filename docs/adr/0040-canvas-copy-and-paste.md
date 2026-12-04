# Canvas: copy and paste, in one board and across boards

Status: accepted (2026-12-04).

Each Session has its own board (ADR 0033), and many elements point to files of that Session: a note or html element names a file in `panels/`, an image or file element names a file in `frontend/canvas/files/`, and a link card's `preview.imagePath` names its stored preview image there. Copy and paste put only the element JSON on the clipboard. That worked in one board. On the board of another Session the paths named files that do not exist there: a pasted image showed nothing and a pasted note or html panel came out empty. Only elements that are pure data (shapes, text, arrows, icons, braces) worked.

**Decision:** a copy is always a new, independent element with its own files. The clipboard names the Session it came from and carries the text of copied notes and html. The core copies images and files between Sessions.

Example: copy an html panel and an image on board A, paste on board B. B gets a new `.html` file made from the panel's text and a copy of the image in its own `canvas/files/`. Editing either board later does not change the other.

## The clipboard text

`{ "harness-canvas": 1, "session": "<id>", "texts": { "<path>": "<text>" }, "elements": [...] }` as `text/plain`.

- `session`: the Session of the board that copied.
- `texts`: the text of each copied note and html element, by its `path`, as the board has it now (unsaved edits too). A note not read yet has no entry: the copy starts reading it, so a second copy has it.
- `elements`: as before. Arrows to elements not copied become loose ends at that element's center. Pins are not pasted.
- Text from an older build (no `session`) pastes as a paste in the same Session.

Image bytes are not put on the clipboard: images can be up to 20 MB, files up to 100 MB, and the core can copy them directly.

## In the same Session (paste, duplicate)

Unchanged:

- Each element gets a new id and moves by one step (24 px), and one more per repeated paste while the last paste stays where it was placed.
- A note or html gets a new file with a copy of the current text (`NoteFiles.copy`). The two elements are separate: editing one does not change the other.
- An image, file or link preview image keeps the same path. These files never change after they are added, so sharing them is safe.
- A terminal gets no shell ("Start a new shell" on the copy).
- One undo step. Undo removes the elements and keeps the new files.

## On the board of another Session

- A note or html gets a new file in this Session, made from `texts`. A missing entry gives an empty file.
- Images, files and link preview images are copied in one `FrontendCopyFiles` call. A name that is already used gets a suffix (`map-2.png`).
- When that call fails (the other Session was deleted, a file is gone, too large): image and file elements are left out, a link card keeps its web image (`preview.image`), arrows bound to left-out elements get loose ends, and the board shows a notice. The other elements are still pasted.
- Terminals and pins behave the same as in one Session.
- One undo step, as above.

## `FrontendCopyFiles { session_id, dir, from_session_id, paths }` (Rust)

Copies files that a Frontend of `from_session_id` added into `frontend/<dir>/` of `session_id`. It returns `AddedFiles` in the order of `paths`.

- Each path is relative to the other Session's `frontend/` and must be in a folder a Frontend adds to (not a top-level file such as `canvas.json`, not `tools/` or `files/`).
- The real path of the opened file (links resolved) must be inside that Session's `frontend/`. A link that points outside is refused.
- Same limits and rules as `FrontendAddFiles`: images up to 20 MB, other files up to 100 MB, never overwrites, and one refused file refuses all.
- An unknown Session or a missing file gives `not_found`.

This is a core primitive (ADR 0002): the webview cannot read another Session's files, and a second Frontend gets the same behavior.

## Consequences

- The clipboard text grows with the text of copied notes and html. This is small compared to images.
- Copied images use disk space in each Session. That follows ADR 0036: board files are copied, not referenced.
- Pasting into another app gives the JSON text, not an image. A later change could also put `image/png` on the clipboard.
