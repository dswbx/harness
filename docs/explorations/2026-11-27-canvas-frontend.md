# Canvas Frontend: obstacles and canvas libraries

2026-11-27. tldraw SDK 5.x (docs for 5.3, `main` of `LicenseManager.ts`), Quickdraw 0.3.0 (`main`, read only, not run), React Flow / xyflow (read from docs only). Repo at `e234e3b`.

Idea: a second Frontend, a canvas. Panels are not docked; the user inserts them as components from a toolbar. One floating, resizable, minimizable Main Thread chat. Normal drawing shapes; a text box can become an artifact the Agent edits. Side Threads start from an artifact or from a selected area of the board.

**Observed:**

- tldraw license check (`packages/editor/src/lib/license/LicenseManager.ts`, `getIsDevelopment`): a hostname ending in `.localhost` is development only if `NODE_ENV !== 'production'`; otherwise `http:`, or `https:` on a loopback host, or `NODE_ENV !== 'production'`. A packaged Tauri build (`tauri://localhost` on macOS, `http://tauri.localhost` on Windows, production `NODE_ENV`) is production. `bun run dev` is development.
- tldraw docs (`tldraw.dev/sdk-features/license-key`): production without a key stops rendering the editor after 5 seconds and sends the SDK version and page URL to tldraw. Licenses: Trial (100 days), Hobby (watermark, non-commercial, approved case by case), Commercial (price from sales). The code also has a `NATIVE_LICENSE` flag. Grace period: code says 5 days, docs say 30.
- Spike [../spikes/tldraw-tauri.md](../spikes/tldraw-tauri.md) (tldraw 5.6.2, tauri 2.12.7, release build, no key): the page sees `tauri://localhost` (hostname `localhost`), state is `unlicensed-production`, the editor works for 5 seconds, then `LicenseProvider.tsx` swaps it for a hidden `tl-license-expired` div. The window is blank. With the app CSP, tldraw's CDN fonts are blocked (self-host with `@tldraw/assets`), fill patterns need `blob:` in `img-src`, and a tracking ping to `cdn.tldraw.com` is blocked by `connect-src` (tldraw catches it).
- Same spike with tldraw 3.15.6 (last stable 3.x, 2026-02-11): the editor keeps working with no key. A "made with tldraw" watermark button (100x36) shows at the bottom right; a click opens tldraw.dev. In 3.x `getIsDevelopment` counts every protocol except `https:` as development, and no state hides the editor when there is no key. Peer deps allow React 19; the spike typechecks.
- tldraw 3.x `LICENSE.md` (tag `v3.15.6`): commercial and non-commercial use and changes to the code are allowed. You must not hide, remove or alter the watermark, or interfere with the key check. Ship it only as part of another app, with a copy of the license.
- 3.15.6 has the APIs we need: `HTMLContainer` shapes, `ShapeUtil.canEdit`, `createBindings`, `richText` on text shapes, `getCulledShapes`, `toImage`, `getSvgString`. Missing compared to 4.x and 5.x: accessibility mode, `canCull`, R-tree indexing (4.4), faster ink (5.2). Moving from 3 to 5 later changes shape, binding, text and style APIs, and 4.x and later need a key.
- Key host matching (`isDomainValid`): a listed host must equal the page hostname (or its `www.` form), `*` matches all, `*.domain` globs, and keys with `NATIVE_LICENSE` treat each host as a regex on `location.href`. A Tauri app on macOS and Linux has hostname `localhost`; on Windows `tauri.localhost`.
- tldraw culling hides off-screen shapes (`display:none`) and does not unmount them (`tldraw.dev/sdk-features/culling`). Embed shapes export as blank placeholders.
- Quickdraw (`github.com/quickdrawjs/quickdraw`): MIT, watermark off with `watermark: false`, no key or phone-home. One human maintainer; most commits are a star-history bot. canvas2d rendering; shape types are a fixed `switch` in `packages/core/src/shapes.js` (no shape registry, no DOM shapes). No arrow bindings, no snapping, no schema version. Good parts: `store.js` (immutable records, diffs, `applyDiff` from remote, undo), `freehand.js`, `geometry.js`.
- Host: `app/src/platform/frontends.ts` takes SharedView, FolderDiff, TasksView, Gallery and MarkdownEditor from the first Frontend in the registry that has them. Today that is chat.
- `scripts/gen-manifests.ts` reads Frontend Tools only from `src/features/renderUi/tools.ts` of each `packages/frontend-*`.
- Inline Thread anchors are text only (`TextAnchor` in `crates/harness-core/src/api/event.rs`), and core accepts them only on a finished Main Thread agent message.
- `render_ui` is hard-wired in core (`RENDER_UI` in `crates/harness-core/src/session/frontend.rs`). Its `placement` (inline, top, bottom, left, right) has no meaning on a canvas.
- Session State logs every patch as `StateChanged` (ADR 0015). A Session's Frontend is fixed at create (`session/meta.rs`).

**Assumed / unverified:**

- Reusable from `frontend-chat` as it is (about 20k lines): markdown, files, changes, terminal, tasks, review, references, `lib/`. Needs a split from the chat layout first: `state/` (Main Thread assumptions), `features/prompt` (`PromptBox` imports `ChatState`), `features/renderUi` (placement and slots), `features/sideChats` (dock tabs), `features/artifacts` (built from transcript items), `features/conversation`, `features/toolDisplay`. Chat only: `shell/`. From a survey, not a full read.
- `scripts/boundaries.ts` has no rule for a shared Frontend package, and a deep import into `@harness/frontend-chat/src/...` from another Frontend seems to pass. Read from code, not run.
- Heavy DOM shapes (xterm, iframes, chats) on a zoomed canvas: CSS scaling breaks xterm's fit addon and WebGL renderer and blurs iframes. Wheel and keys inside a shape fight canvas pan and shortcuts, so shapes need an interact mode. Not tested.
- A canvas document saved to Session State on each drag would flood the Session Log. A watched file in the Session's `frontend/` folder (like panel files, ADR 0023) seems a better fit. Needs a version and migrations from the first release.
- Area capture: the Html frame self-serialize approach in [2026-11-04-artifact-image-capture.md](2026-11-04-artifact-image-capture.md) may work for frames on the canvas too. Structured context (shape ids and text) is the safe first step.
- Library fit, by docs: tldraw has the best drawing, bindings and React shapes, but needs a paid key in the shipped app. React Flow (MIT) hosts any React node, has edges bound to nodes and virtualization, but no freehand. Quickdraw would need a DOM shape layer, interact mode, bindings, snapping and culling for DOM: most of the hard parts.

- Own canvas, rough size (guess, not built): camera (pan, zoom, pinch) ~300 lines; versioned document store with diffs and undo ~600; selection, marquee, spatial index, move and resize handles ~1000; shape registry with React shapes, interact mode, off-screen unmount ~800; freehand with `perfect-freehand` ~300; geo shapes, notes and in-place text editing ~800; arrows bound to shapes ~800; snapping and guides ~500; copy, paste, z-order, groups, shortcuts ~600; region export ~400; toolbar and style UI ~500. About 6 to 7k lines for a usable first version. Rotation, touch, accessibility and many shapes at once can double it. React Flow as the base covers camera, selection, React nodes, edges and culling, which removes about 40%.

**Open questions:**

- Does tldraw count a free, distributed desktop app as commercial? What does a `NATIVE_LICENSE` cost?
- A Hobby key with hosts `localhost` and `tauri.localhost`: does it render in the release build, and where does the watermark show? Rerun the spike with the key.
- React Flow plus a freehand layer (`perfect-freehand` or Quickdraw's `freehand.js`): does a freehand layer in flow coordinates feel right at all zoom levels? Spike it.
- Our own document format with the library only drawing it, or the library's store as the format?
- Text box to artifact: which copy is the source of truth, the shape's rich text or the artifact `.md` file?
- Shape and area anchors for Side Threads: a new additive Event field next to `TextAnchor`?
