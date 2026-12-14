# Canvas design tools plan

Working in: `packages/frontend-canvas` (schema, ops, board, elements, view, `instructions.md`, `manifest.json` via `scripts/gen-manifests.ts`), `packages/ui` only if a new primitive is needed (icon picker popover uses existing `Popover`/`Command` if present), `docs/plans`, `GLOSSARY.md` (Group, Brace, Icon).

## Context

Design-canvas features: groups, line, curly brace, Lucide icons with labels, Shift constraints, fewer tooltips. Canvas Document stays `version: 1`: every change is additive (optional fields or new element types). Older builds keep unknown fields and draw unknown types as placeholders (`isUnknownElement`), so nothing is lost on downgrade (AGENTS.md compat rule).

## 1. Groups

Model (Excalidraw style, flat): optional `groups?: string[]` on every element, innermost first. Array order stays z-order; no container element, no React Flow `parentId`.

- Why flat: no change to z-order, arrows, pins, hit tests or the Agent's ops. Nesting = longer list.
- Group: ⌘G on 2+ selected (also ElementMenu "Group"). Adds a new id to the front of each element's `groups`. One `update` op per element, one undo step. Also moves members to be contiguous in z-order at the topmost member's index (`reorder`), like Figma.
- Ungroup: ⌘⇧G (menu "Ungroup"). Drops the outermost group id that the selection shares.
- Selection (`doc/selection.ts`): click on a member selects its outermost group (all members). Double-click inside a selected group drills one level in; click outside resets. Marquee selects whole groups only (any member touched → whole group), unless already drilled in.
- Visuals: dashed bounding box around the selected group (overlay, not a node); members show no own resizer. Group resize: one `NodeResizer`-like overlay on the group box, scales members' `x,y,w,h` (text: `w` only, arrows: loose ends move, bound ends follow).
- Move, delete, copy/paste, duplicate act on the whole group. Paste remaps group ids (new ids, so the copy is its own group).
- Agent (ADR 0039): group and ungroup as `canvas_edit` ops (`group: { ids }` returns the new group id, `ungroup: { id }`), built on the same pure `doc/` function the ⌘G path uses. `instructions.md` one line.
- Tests: `ops`/`selection` unit tests (group, ungroup, nested, drill-in, paste remap), parse test with old v1 fixture (no `groups`) and new fixture.

## 2. Line

Reuse `arrow` with `heads: "none"`: it is already a line (bend, label, binding). No schema change.

- New tool `line` (key `N`; `L` is the area tool) in Toolbar/uiState; `finishGesture` makes `makeArrow(..., { heads: "none" })`.
- StylePanel already edits heads, so line ↔ arrow is one toggle.
- No binding: a line's ends are always points. The line tool skips the hit test; dragging a line end onto an element does not connect it (no drop-target highlight). Rule: `heads: "none"` + both ends points = line; toggling heads on a line keeps its point ends.

## 3. Curly brace

New element type `brace`: box `x,y,w,h`, `facing: "left" | "right" | "up" | "down"` (where the tip points), `label: string`.

- Drawn in an SVG inside the box (`BraceNode`): two quadratic halves meeting at a tip in the middle of the facing side; stroke from style (color, strokeWidth), no fill. Bracket depth = min(short side, 24px) so long braces don't get fat.
- Tool `brace` (key `B`): drag a box. Facing from the drag: taller than wide → tip points away from the drag start x side (default `right`), wider than tall → `down`. StylePanel toggle for the 4 facings.
- Label: double-click edits. `labelAt: "left" | "right" | "top" | "bottom" | "center"`, same enum and placement code as icons (section 4), default = the tip side. Placed outside the box, auto-width like text. StylePanel 5-way toggle shared with icons.
- Resize: `NodeResizer`; Shift keeps ratio.
- Agent: listed in `instructions.md` ("`brace` groups a few elements visually; `facing` toward the label"). Make helper in `doc/make.ts`, schema in `doc/schema.ts`, manifest regenerated.
- Old builds: placeholder box (fine).

## 4. Icons (Lucide)

New element type `icon`: box, `name` (Lucide kebab name, e.g. `database`), `label: string`, `labelAt: "bottom" | "top" | "left" | "right" | "center"` (default `bottom`).

- Render: `DynamicIcon` from `lucide-react/dynamic` (lazy loads one icon chunk per name, keeps bundle small). Unknown name → dashed placeholder with the name. Color = style color, stroke width from `strokeWidth`.
- Box is the icon square; the label sits outside it (`center`: over the icon). Bounds for hit test / selection / arrows: icon box only (label is decoration like an arrow label), `measured` reports box+label so the Agent sees the real footprint.
- Insert: Toolbar button `I` opens an icon picker popover (search over `iconNames`, virtualized grid via `VirtualList`/`ScrollArea`, recent icons in `storedValue`). Pick, then click/drag on the board to place (like shape tools); Esc cancels.
- Double-click an icon: edit label (empty label → editor opens). Label position: 5-way toggle in StylePanel (icons for top/bottom/left/right/center). Changing icon: StylePanel "Icon" button reopens picker for the selection.
- Resize keeps the square by default (icons are square); Shift not needed but harmless.
- Agent (ADR 0039): creates and edits icons by `name`; `canvas_edit` rejects names not in `iconNames` with a clear error (list is in the TS tool handler). `instructions.md` line.

## 4b. Label place and icons on rects and ellipses

All fields optional, so older boards load unchanged and older builds keep them (still `version: 1`).

- Label place: `align` (`start` | `middle` | `end`, as on text) and `valign` (`top` | `middle` | `bottom`). Absent: centered. StylePanel: one 3×3 "Label" grid.
- Icon: `icon` (Lucide name; absent: none), `iconAt` (9 spots, `top-left` … `bottom-right`; default `top-left`), `iconPlace` (`inside` default, `edge`: centered on the border like a badge, `outside`), `iconShape` (`none` default, `circle`, `square`), `iconFill` (`none` | `semi` | `solid`, only with a shape). The icon takes the shape's color, label size (its size) and stroke. At `center` it is always inside. An ellipse's corner spots are on its curve.
- Inside at the label's spot, the icon sits in the label's line (center: above the label).
- Paint (`iconPaint`): fill `none` with a shape is a ring; `semi` a 16% tint; `solid` the full color with the glyph in the ground. Mixed with the ground, not see-through, so an edge icon hides the line under it.
- Icon elements: `shape` (same values) with `style.fill`.
- StylePanel: under a line, "Add icon" opens the icon picker left of the panel. With an icon: the icon (change, remove), Position (3×3 anchor + Inside/Edge/Outside), Shape, Fill (off without a shape). Icon elements get Shape and Fill rows.
- Agent: `canvas_edit` takes the same fields; `icon: null` or `"none"` removes the icon and its other fields.
- Design: the "Canvas: icons on rectangles" design canvas (hi-fi page).

## 5. Shift constraints

Shared: `ui.shift` tracked like `ui.space` (keydown/keyup/blur in `useBoardKeys`), read live by gestures and resizers.

| Gesture                                     | Shift does                                     |
| ------------------------------------------- | ---------------------------------------------- |
| Draw rect                                   | square                                         |
| Draw ellipse                                | circle                                         |
| Draw line / arrow                           | angle snaps to 15° steps                       |
| Draw brace                                  | lock to pure vertical or horizontal span       |
| Draw icon                                   | always square (Shift no-op)                    |
| Resize rect / ellipse / brace / placeholder | keep aspect ratio (`keepAspectRatio={shift}`)  |
| Resize image                                | keeps ratio by default; Shift resizes freely   |
| Drag arrow/line end (point node)            | 15° snap relative to the other end             |
| Move elements                               | lock to dominant axis (x or y) from drag start |
| Group resize                                | keep ratio                                     |

- Draw: in `finishGesture` and the live preview (`useBoardGestures`), constrain `b` before computing `box`/ends: `constrainBox(a, b)` and `snapAngle(a, b, 15)`, pure helpers in `doc/geometry.ts` with unit tests.
- Resize: `NodeResizer keepAspectRatio` is read on each update in xyflow 13; verify, else wrap with `onResize` correction.
- Axis lock on move: in board's node drag handler, project `dx,dy` onto the larger axis while Shift is down.

## 6. Tooltips

- Notes: remove `coverTip` from `NoteNode` (the hover tooltip "name · double-click to edit"). Drop the `coverTip` prop from `EmbedShell` if no one else uses it. File name stays reachable via ElementMenu (add "Reveal file" / show name in menu header if not there).
- Images: no tooltip found in `ImageNode` (only `alt`). Candidates: `FileCard` native `title={el.name}` (image dropped as `file`), `LinkNode` URL tooltip on link cards with preview images. Confirm which one in the preview, then remove (see question 2).

## 7. Agent creates links, images, files (ADR 0039)

- `link`: `canvas_edit` create with `url` (http/https only, else error). Same path as a user paste: element made by the shared `doc/` helper, then `Board.fetchPreview` reads the page (Link Previews, ADR 0036). Preview fetch must run without the View mounted (Agent edits while board closed): move the trigger to the store if it lives in the View today.
- `image` / `file`: create with `source`: a path the Agent names (absolute or Workspace-relative), limited to the Workspace and the Session Directory. Resolve symlinks and `..` first, then check the real path is inside one of them; anything else → error naming the allowed folders. Same copy step as a user drop (`doc/files.ts`): copied into the Session's `frontend/`, so the element never points at the original. `image` reads `naturalW`/`naturalH` from the file, `file` fills `name`, `size`, `mime`. Missing or unreadable file, or non-image for `image` → clear error. Copy runs in the tool handler (TS, via the platform file API), before the op is applied.
- Optional `w`/`h`: default like a drop (image fit to a max size, ratio kept).
- `instructions.md`: drop "you do not make them" for these three; one line each on how. Pins and terminals stay user-only.
- Tests: tool handler creates each from a fixture file / URL, errors on bad input, result equals a user drop/paste of the same input.

## Order

1. Tooltips (tiny, ship alone).
2. Shift constraints for existing shapes (helpers + tests), line tool.
3. Groups (biggest: model, selection, overlay, ops, clipboard).
4. Brace.
5. Icons (picker + DynamicIcon).
   5b. Agent creates links, images, files (section 7), independent of the rest.
6. Per step, not at the end: Agent path (ADR 0039), `instructions.md`, GLOSSARY, manifest, fixtures, preview check.

Each step its own PR. 1+2 and 4 and 5 are independent; 3 touches selection, so do it before 4/5 or rebase them.

## Verify

- `bun run typecheck`, `bun run test` (new unit tests: geometry helpers, group ops/selection, parse of old fixture without new fields, new types round-trip), `bun run check:generated`.
- Preview (`app-alt-port`): draw each shape with/without Shift, group/ungroup/drill-in, place icon + label at each position, brace in 4 facings, hover notes/images (no tooltip), undo/redo each.

## Decisions (2026-12-03)

- Lines do not bind to elements.
- Brace has its own label with `labelAt` placement, shared with icons.
- Agent can do everything the user can on the board, wherever possible: ADR 0039 (accepted). Every step here ships its Agent path in the same PR.
- Agent creates links, images and files (section 7). Pins and terminals stay user-only.
- Accepted suggestions: images keep ratio, Shift = free; remove both candidate image tooltips (link card URL, file card name); Shift on resize keeps ratio (square only when drawing); double-click on a grouped element drills in first, second edits.
- Agent image/file `source` limited to Workspace + Session Directory (real path, symlinks resolved).
