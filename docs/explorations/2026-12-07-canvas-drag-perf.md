# Canvas drag performance on a medium board

2026-12-07. `@xyflow/react` 13.0.3, React 19, Chrome in the app's browser pane. Board: the browser mock's `mock-canvas-medium` ("Room board", made-up content): 3 frames, 36 rects, 21 arrows, 7 texts, 6 html elements (one a 200-row table), 2 link cards, an image, a note, a pin. Zoom 0.6, so the 6 html frames are live.

## How it was measured

- Production build of the mock (`app-prod-mock`, port 1433). The dev build is 2-3x slower (StrictMode, React's render logging) and misleads.
- JS time per step: dispatch a synthetic `pointermove` + `mousemove` (React Flow's drag listens to mouse events), then 10 microtasks (React flushes the store update there). Median and p90 over 60 steps.
- What rendered: clear the PerformedWork bit (`flags & 1`) on every fiber of the root, fire one step, then list the fibers that have it again.
- `new Profiler(...)` (JS Self-Profiling) works on the dev and preview servers (`Document-Policy: js-profiling` in `app/vite.config.ts`). Samples are ~12 ms apart: use many steps.
- A hidden browser pane runs no `requestAnimationFrame`: frame-time numbers need the pane on screen.

## Observed

| JS per step (ms, median / p90) | before     | after     |
| ------------------------------ | ---------- | --------- |
| drag a shape in a frame        | 5.5 / 10.3 | 1.8 / 2.3 |
| drag a frame (12 members move) | 5.2 / 9.8  | 2.1 / 2.5 |
| drag the big html element      | 6.5 / 8.0  | 1.2 / 1.7 |
| pan (wheel)                    | 0.8 / 0.9  | 0.5 / 0.7 |

- Before: ~1100 component renders per drag step. `View` read the whole store snapshot (`useCanvas`), so each document change rendered the Master Chat (transcript, prompt editor), side chats, task panel, toolbar (~25 tooltips), style panel and every arrow. Arrows also got new edge objects from the flow mapper each time and read the whole document.
- After: 18 renders per step: the dragged node, the arrow attached to it, its resize handles.
- Pan was cheap in JS before; most of a pan frame is the browser's layout and paint.
- The Master Chat's `VirtualList` runs a layout effect that reads `scrollHeight` on every render (`footer` is new JSX each time). It no longer runs during board drags; it still runs on each chat render while streaming.

## Assumed / unverified

- The real board that felt slow has the same mix at about 2/3 the size, so the same fixes should apply.
- Paint cost of many live html frames was not measured (needs the pane on screen).

## Open questions

- Is the `VirtualList` layout read per chat render worth fixing for long streaming Turns?
- Would `contain: layout` on nodes cut layout time while dragging? Resize handles sit outside the node box, so `contain: paint` would clip them.
