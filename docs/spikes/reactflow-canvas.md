# Spike: tldraw-like whiteboard on React Flow

Code: `spikes/reactflow-canvas/` (standalone, own `package.json`, not in the bun workspaces). Verified 2026-12-02, macOS, in the Claude built-in browser (Chromium). Not tested in a Tauri WKWebView. Question: can React Flow (MIT) feel close enough to tldraw for free thinking, and how hard are text at zoom, loose arrows and xterm at zoom?

Short answer: yes, it can feel close for the basics. React Flow gives the viewport, node drag, resize and marquee. Everything that makes it a whiteboard is our own code: about 2,160 lines. The biggest real problem is xterm mouse selection at zoom levels other than 100%. That problem is not specific to React Flow.

## Versions

- @xyflow/react 13.0.3 (released 2026-11-23). v13 changed the change API: `onNodesChange` gets a `NodeChangeset` (iterable, `.applyTo(nodes)`); `applyNodeChanges` is no longer exported. `colorMode` is now `forceColorMode`. New `zIndexMode` prop.
- react 19.3.1, vite 8.4.1, @vitejs/plugin-react 6.3.1, typescript 6.0.3
- tailwindcss + @tailwindcss/vite 4.3.5
- @xterm/xterm 6.0.0, @xterm/addon-fit 0.11.0, marked 18.4.0
- bun 1.3.13
- Production bundle: 894 kB JS (267 kB gzip), 36 kB CSS. Not optimized.

## Run

```sh
cd spikes/reactflow-canvas
bun install
bun run dev        # http://localhost:1440
```

`.claude/launch.json` has the entry `reactflow-canvas-spike` (port 1440). The document is saved in localStorage (`rf-canvas-spike:doc`). The `{ } json` button (bottom right) shows it, lets you edit it, and has `reset`.

Debug handles in the console: `__rf` (React Flow instance, for example `__rf.zoomTo(2)`), `__store` (`getState()`, `updateDoc()`), `__terms` (xterm instances by shape id).

## Design

- Our own JSON doc is the source of truth: `{ version: 1, shapes: [...] }`. Array order is z-order. Shape types: `rect`, `ellipse`, `text`, `markdown`, `terminal`, `arrow`. Arrow ends are `{ shape: id }` (bound) or `{ x, y }` (loose).
- `flow.ts` derives React Flow nodes and edges from the doc on every change. It reuses node objects when nothing changed.
- React Flow change events (move, resize, select) are written back into the doc. React Flow never owns state.
- Custom (not React Flow): creation tools, arrow geometry and handles, hit testing, undo/redo, clipboard, keyboard, edit mode, style panel, persistence.

## Keyboard

| Key                                   | Action                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------ |
| V H R O T A                           | select, hand, rectangle, ellipse, text, arrow                            |
| M K L                                 | markdown box, terminal, select area                                      |
| Delete / Backspace                    | delete selection                                                         |
| Cmd+Z, Cmd+Shift+Z (Cmd+Y)            | undo, redo                                                               |
| Cmd+C, Cmd+V, Cmd+D, Cmd+A            | copy, paste, duplicate, select all                                       |
| `]` `[`                               | bring to front, send to back                                             |
| Enter                                 | edit the selected shape or arrow label                                   |
| Escape                                | leave edit/interact mode, else back to select tool, else clear selection |
| Shift+1, Shift+0                      | zoom to fit, zoom to 100%                                                |
| Space+drag, wheel, pinch or Cmd+wheel | pan, pan, zoom                                                           |

## What works (checked in the browser)

- Toolbar at the top with all tools and shortcuts. Undo/redo buttons.
- Click to create a shape with a default size at the pointer, or drag to create it with the dragged size. The tool goes back to select after one shape, like tldraw.
- Double-click on empty canvas creates a text shape, like tldraw.
- No handles, no grid by default. `Dots` in the zoom bar shows a dot background.
- Wheel pans, pinch (ctrl+wheel) zooms, Cmd+wheel zooms, Space+drag pans, hand tool pans. Zoom bar bottom left: `−`, percent (click = 100%), `+`, `Fit`.
- Select: click, Shift+click, marquee on empty canvas (partial overlap). Move one or many. Resize one shape with `NodeResizer` (corner and edge handles styled like tldraw).
- Rectangle and ellipse: color, fill (none, semi, solid), stroke width, label font size. Double-click edits a centered label that wraps.
- Text: width resize only (left and right handles); text reflows, height is automatic. New text has auto width until you resize it. Size, weight, color, align. Empty text is removed when you leave it.
- Arrows: drag from shape to shape; ends clip to the rectangle or ellipse outline and follow on move. Loose ends on one or both sides. Select an arrow to get three handles: drag an end to move it, drop it on a shape to bind it; drag the middle handle to bend. Straight or curved, heads none/end/both, color, width. Double-click or Enter edits the label.
- Style panel on the right. With nothing selected it edits the defaults for new shapes.
- Markdown box: look copied from `PromptBox` (rounded-2xl card, `bg-card`, `px-3 pt-3 pb-2`, `text-sm`, muted footer row). Double-click enters interact mode with a textarea and an Edit/Preview switch. Escape or click outside leaves.
- Terminal: xterm with fit addon and a fake shell (`help`, `echo`, `ls`, `pwd`, `date`, `whoami`, `cat notes.txt`, `seq`, `colors`, `clear`, history with up/down, Ctrl+C). Same interact mode. Outside interact mode a transparent layer covers xterm, so the node drags and the wheel pans the canvas.
- In interact mode, letter keys do not switch tools, and a wheel event inside the box is not cancelled and does not pan the canvas.
- Undo/redo (own stack of doc snapshots; one entry per drag, resize or edit session), copy/paste/duplicate (paste offsets by 24 px, arrows between copied shapes stay bound), delete (arrows bound to a deleted shape keep a loose end), front/back.
- Area tool: drag a rectangle; the ids of shapes inside and touching are logged to the console and shown in a toast.
- Edit JSON in the debug panel and apply: I added a violet rect and a curved, labelled arrow bound to the markdown box by hand-written JSON. It rendered correctly and undo works on it.
- No console errors. One warning: React Flow asks for a Pro subscription when the attribution is hidden (`proOptions.hideAttribution`). MIT allows removing it.

Screenshots: `spikes/reactflow-canvas/screenshots/` (overview after a JSON edit, arrows, terminal at 100% and 200%, text and markdown editing at 200%, 50% zoom, area select).

## What felt off compared with tldraw

- Multi-select has no group box. Each shape gets its own outline. Resize works for one shape only. No group resize, no rotation.
- You cannot drag an arrow by its body. You move its ends. tldraw moves arrows with the selection and lets you drag them.
- Marquee selects an arrow when a connected shape is selected (React Flow rule), not when the brush touches the arrow line.
- Hollow shapes are selected by a click anywhere inside the box. tldraw only hits the outline or the label.
- Arrow labels and handles live in one layer above all shapes. A shape on top of an arrow does not cover its label.
- No snapping, no alignment guides, no precise arrow anchors, no arrow-to-arrow binding, labels do not grow the shape.
- Shift+click relies on React Flow's key state (from keydown), not on `event.shiftKey`. Fine for people; synthetic test clicks need a real Shift keydown.
- After a custom drag (creation gesture, arrow handle) the browser fires a click on the pane, which clears the selection. I had to swallow that click.
- Once, a double-click right after leaving edit mode did not enter edit mode. I could not reproduce it.
- The terminal session is not saved. Deleting a terminal and undoing gives a fresh shell.

## Hard part 1: text editing at zoom

Works at 50%, 100% and 200%.

- Text and labels are `contentEditable="plaintext-only"` divs inside React Flow's CSS transform. Caret, typing and wrapping work at every zoom level. Text is crisp at 200% in Chromium.
- `document.caretRangeFromPoint` gives the right position under the transform, so the caret lands where you double-click (checked at 200%).
- React must not re-render the editable div while you type. The text is set once when editing starts; `onInput` writes to the doc.
- Auto height: the doc stores only the width. React Flow measures the height; we keep the measured size in a map and bump a counter so bound arrows re-clip.
- Classes `nodrag nopan nowheel` stop React Flow from dragging or panning while you edit.
- Not tested: Tauri's WKWebView. WebKit can show blurry text in scaled layers during zoom.

## Hard part 2: loose arrows

Works, with about 300 lines of our own code.

- React Flow edges need a source node and a target node, and both need a handle. Every node has one invisible 1 px handle, and `connectionMode` is `Loose`. Without that, React Flow logs error 008 and draws nothing.
- A loose end is a hidden 2 px "point" node (`pointer-events: none`). It is selectable and draggable, so marquee and multi-move carry loose ends with the rest.
- We do not use React Flow's handle positions or edge paths. `geometry.ts` computes the line from the doc: it clips to the rectangle or ellipse outline with a small gap, and a curve is a quadratic bezier through a "bend" point.
- End and bend handles are divs in `EdgeLabelRenderer` with our own pointer code. On drop, a hit test on the doc rebinds the end.
- The doc format stays simple for agents: `{ "from": { "shape": "r1" }, "to": { "x": 720, "y": 300 }, "bend": 40 }`.

## Hard part 3: xterm at zoom

Looks fine, but mouse selection is wrong at any zoom other than 100%.

- xterm 6 uses the DOM renderer by default. Text is crisp at 200% and small but readable at 50%.
- Fit addon and `ResizeObserver` use layout pixels, which a CSS transform does not change. Cols and rows stay 66×15 at 50%, 100% and 200%. This is correct.
- Typing works at all zoom levels.
- Mouse selection: xterm maps `clientX/Y` with `getBoundingClientRect()` (scaled) against its unscaled cell size. Test with double-click on a word:
  - 100%: double-click on `gamma` selects `gamma`.
  - 200%: double-click on `three` (row 5) selects an empty row further down.
  - 50%: double-click on `green` (row 7) selects `~/harness` (row 4).
- This happens with any CSS-transform canvas, tldraw included.
- Possible fixes (not built): (a) counter-scale: render xterm with `fontSize × zoom` inside a wrapper with `transform: scale(1/zoom)`, and refit when zooming ends; (b) render the terminal in an overlay outside the transformed viewport and position it with `flowToScreenPosition`; (c) on interact, zoom the canvas to 100% around the terminal.

## Checks against the exploration

`docs/explorations/2026-11-27-canvas-frontend.md` (branch `dswbx/canvas-frontend-tldraw-39f270`) lists some guesses. This spike checks two of them:

- "CSS scaling breaks xterm's fit addon": not seen. Fit stays correct at every zoom level, because it uses layout pixels. What breaks is mouse selection (see hard part 3). The WebGL renderer was not tested; the default DOM renderer is crisp.
- "Wheel and keys inside a shape fight canvas pan and shortcuts, so shapes need an interact mode": confirmed. The interact mode here (double-click in, Escape or click outside out, `nodrag nowheel nopan` while active, a cover layer while inactive) fixes it.
- Size: the exploration guesses 6 to 7k lines for an own canvas, and about 40% less on React Flow. This spike is about 2,160 lines, without freehand, snapping, groups, rotation, export or a document version and migration story.

## Agent-editable format

The demo doc is 13 shapes and 2.2 kB of JSON. Shapes are flat objects with short, plain fields. Arrows bind by shape id, so an agent can connect things without knowing coordinates. An agent still has to pick `x`/`y` for new shapes; there is no auto-layout.

## Rough line counts

| Part                                                                                | Files                                        | Lines  |
| ----------------------------------------------------------------------------------- | -------------------------------------------- | ------ |
| Doc model, palette, seed                                                            | `doc.ts`                                     | 139    |
| Store: undo/redo, clipboard, delete, z-order, styles, persistence                   | `store.ts`                                   | 283    |
| Doc to React Flow mapping, node cache                                               | `flow.ts`                                    | 83     |
| Canvas: React Flow config, change handling, tools and gestures, keyboard, edit exit | `Canvas.tsx`                                 | 388    |
| Rect, ellipse, text nodes and resizers                                              | `nodes/shapes.tsx`, `nodes/EditableText.tsx` | 155    |
| Arrows: geometry, edge, handles                                                     | `geometry.ts`, `ArrowEdge.tsx`               | 216    |
| Markdown box                                                                        | `nodes/MarkdownNode.tsx` (+ ~70 CSS)         | 81     |
| Terminal and fake shell                                                             | `nodes/TerminalNode.tsx`, `shell.ts`         | 179    |
| Toolbar, style panel, zoom bar, JSON panel, area toast                              | `ui/*.tsx`                                   | 373    |
| Styles (theme tokens, React Flow overrides, markdown)                               | `index.css`                                  | 237    |
| Total                                                                               |                                              | ~2,160 |
