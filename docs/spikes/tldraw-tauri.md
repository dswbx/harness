# Spike: tldraw SDK in a packaged Tauri 2 app, no license key

Code: `spikes/tldraw-tauri/` (standalone, own `[workspace]`). Verified 2026-11-27, macOS. Question: does `<Tldraw />` render in a release Tauri build with no license key, and what does it see?

## Versions

- tldraw 5.6.2 and @tldraw/assets 5.6.2 (pinned exact)
- tauri 2.12.7, tauri-build 2.7.6, @tauri-apps/cli 2.12.6, @tauri-apps/api 2.12.5
- react 19.3.1, vite 8.4.0, bun 1.3.13, rustc 1.99.1
- macOS 26.7.3 (25G342)

## Setup

- Vite + React frontend renders `<Tldraw />` full window. No license key.
- CSP is the real app CSP from `crates/harness-tauri/tauri.conf.json` (`csp` and `dangerousDisableAssetCspModification: ["style-src"]`).
- `src/report.ts` loads first. It wraps `console.log/info/warn/error`, `window` `error` and `unhandledrejection`, and `securitypolicyviolation`. It sends each line to the Rust command `report`, which prints it to stdout.
- `src/main.tsx`: keeps the editor from `onMount`. At 0.5s it creates one geo shape. At 1s, 4s, 7s and 12s it reports `.tl-container` and `.tl-canvas` size and style, watermark elements, the license gate element, shape count, license state, and `document.body.innerText`. At 13s it calls the Rust command `quit`.
- License state comes from `editor.licenseManager.state.get()` (`licenseManager` is `@internal` on `Editor`, set by `<TldrawEditor />`).
- Build: `bunx tauri build --bundles app` (release, Vite production build). Run: `./run.sh <name>` starts `TldrawSpike.app/Contents/MacOS/tldraw-tauri-spike` with a 40s cap and writes `runs/<name>.log`.

## Runs

1. `run-1-cdn`: default asset URLs (cdn.tldraw.com).
2. `run-2-self-hosted`: `assetUrls={getAssetUrlsByImport()}` from `@tldraw/assets/imports.vite`.
3. `run-3-img-blob`: run 2 plus `blob:` in `img-src` (the CSP change was reverted after the run).

## Observed output (run 2, trimmed)

```
[js] +0ms location.href=tauri://localhost
[js] +0ms location.origin=tauri://localhost
[js] +0ms location.protocol=tauri:
[js] +0ms location.hostname=localhost
[js] +0ms import.meta.env.MODE=production PROD=true
[js] +26ms console.log: No tldraw license key provided!
[js] +26ms console.log: A license is required for production deployments.
[js] +44ms csp: connect-src blocked https://cdn.tldraw.com/5.6.2/watermarks/watermark-track.svg?version=5.6.2&license_type=unlicensed&url=tauri%3A%2F%2Flocalhost&environment=production
[js] +67ms onMount license.state=unlicensed-production isDevelopment=false
[js] +553ms t=0.5s created geo shape; shapes=1
[js] +1017ms [t=1s] .tl-canvas=1200x768 display=block visibility=visible
[js] +1017ms [t=1s] watermark=[] licenseGate=absent
[js] +1017ms [t=1s] shapes=1 editor.isDisposed=false license.state=unlicensed-production
[js] +4016ms [t=4s] .tl-canvas=1200x768 display=block visibility=visible
[js] +4016ms [t=4s] shapes=1 editor.isDisposed=false
[js] +7016ms [t=7s] .tl-container=1200x768 display=block visibility=visible
[js] +7016ms [t=7s] .tl-canvas=missing
[js] +7016ms [t=7s] watermark=[] licenseGate=present
[js] +7016ms [t=7s] shapes=1 editor.isDisposed=true
[js] +7017ms [t=7s] body.innerText=""
[js] +12016ms [t=12s] .tl-canvas=missing ... editor.isDisposed=true, body.innerText=""
[rs] quit
```

All three runs show the same license result. From 1s to 4s the canvas and UI exist and have full size. At 7s (and 12s) the canvas is gone, the editor is disposed, the page has no text, and only the empty outer `.tl-container` div and a hidden `tl-license-expired` div are left. No watermark element appears at any time. The editor works for about 5 seconds, then the window is blank.

Not observed directly: no screenshot was taken. "Visible" and "blank" come from DOM measurements and `innerText`, not from looking at the window.

## CSP problems and fixes

| What                                                                                                                                         | Directive     | Runs    | Fix                                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 16 fonts from `https://cdn.tldraw.com/5.6.2/fonts/*.woff2` blocked, plus 32 `console.error: NetworkError` (FontManager `console.error(err)`) | `font-src`    | 1       | Self-host with `@tldraw/assets` (run 2: gone)                                                                                                                            |
| License tracking ping `https://cdn.tldraw.com/5.6.2/watermarks/watermark-track.svg?...&url=tauri://localhost&environment=production` blocked | `connect-src` | 1, 2, 3 | None needed. The ping is sent only for unlicensed or watermarked states. It always uses the CDN, also with self-hosted assets. Blocked is fine; tldraw catches the error |
| 18 `blob:` images blocked (fill pattern images, `defaultStyleDefs.tsx` `URL.createObjectURL`)                                                | `img-src`     | 1, 2    | Add `blob:` to `img-src` (run 3: gone)                                                                                                                                   |
| Icons from CDN (`img-src https:` allows them)                                                                                                | none          | 1       | Self-host anyway, so the app works offline                                                                                                                               |

No violation for translations: English loads without a fetch. Other languages fetch JSON from the asset URLs and would need `connect-src` for the CDN, or self-hosted assets (`'self'`). Not tested.

## License code (node_modules/@tldraw/editor/src/lib)

`license/LicenseManager.ts:210-222` decides dev or production. Vite replaces `process.env.NODE_ENV` with `"production"`, so the bundle reads `endsWith('.localhost') ? false : protocol === 'http:' || (protocol === 'https:' && isLoopbackHost) || false`. `tauri:` with hostname `localhost` gives `isDevelopment = false`.

```ts
// Tauri uses `tauri://localhost` on macOS and Linux and `http://tauri.localhost` on Windows.
if (hostname.endsWith('.localhost')) {
	return process.env.NODE_ENV !== 'production'
}
return (
	protocol === 'http:' ||
	(protocol === 'https:' && this.isLoopbackHost(hostname)) ||
	process.env.NODE_ENV !== 'production'
)
```

`license/LicenseManager.ts:692-715` `getLicenseState`: no key and not development gives `'unlicensed-production'` and the "No tldraw license key provided!" messages.

`license/LicenseManager.ts:68` and `:319-346` `maybeTrack`: `fetch` to `${getDefaultCdnBaseUrl()}/watermarks/watermark-track.svg` with `license_type=unlicensed`, `url=window.location.href` and `environment`.

`license/LicenseProvider.tsx` enforces the stop:

```ts
function shouldHideEditorAfterDelay(licenseState: string): boolean {   // :34
	return licenseState === 'expired' || licenseState === 'unlicensed-production'
}
export const LICENSE_TIMEOUT = 5000                                    // :39
// :69-73
if (shouldHideEditorAfterDelay(licenseState) && showEditor) {
	const timer = setTimeout(() => {
		setGatedManager(licenseManager)
	}, LICENSE_TIMEOUT)
// :80-81
if (shouldHideEditorAfterDelay(licenseState) && !showEditor) {
	return <LicenseGate />
}
// :89 LicenseGate
return <div data-testid="tl-license-expired" style={{ display: 'none' }} />
```

`<LicenseProvider>` wraps the whole editor tree inside the outer `.tl-container` div (`TldrawEditor.tsx:354-388`). So the gate unmounts the editor (store, canvas, UI), and the outer div stays.

`license/Watermark.tsx:26`: the watermark renders only for `'licensed-with-watermark'` and `'unlicensed'` (development). In `'unlicensed-production'` there is no watermark, only the 5s cutoff.

## Build time

- First release `cargo build` (cold `target/`): 43.6s.
- First `bunx tauri build --bundles app`: 39.4s (Vite build plus a rebuild of tauri crates with the `custom-protocol` feature).
- Later `tauri build` after frontend or config changes: 11-14s.
- App bundle: 10.2 MiB (CDN assets), 11.9 MiB (self-hosted assets; `dist/` 4.8 MB).

## Conclusions

- In a release Tauri build on macOS, tldraw 5.6.2 with no key is in `unlicensed-production`. It renders and works for 5 seconds, then unmounts the editor and leaves a blank window. This matches the tldraw docs. The `.localhost` rule does not help: on macOS the hostname is `localhost` (no dot prefix) and the protocol is `tauri:`; and in production the rule returns false anyway.
- A shipped Harness build cannot use tldraw without a license key (or a change to the license check, which this spike did not try).
- Dev builds (`tauri dev`, `http://localhost:1420`) count as development, so the problem shows only in release builds. Not tested here; read from the code.
- If tldraw is used with a key: self-host assets with `@tldraw/assets` (fonts are blocked by the current `font-src`), add `blob:` to `img-src`, and expect the tracking ping to stay blocked by `connect-src` (it fires only for unlicensed or watermarked states).
- Not tested: the behavior with a valid or trial key, Windows (`http://tauri.localhost`), languages other than English.

## Run

```sh
cd spikes/tldraw-tauri && bun install
bunx tauri build --bundles app
./run.sh my-run   # writes runs/my-run.log
```

To get run 1, set `src/assets.ts` to `export const assetUrls = undefined;`.

## tldraw 3.x

Tested 2026-11-30: tldraw 3.15.6 and @tldraw/assets 3.15.6 (highest stable 3.x on npm; pinned exact). Same release Tauri build, same CSP, self-hosted assets. Log: `spikes/tldraw-tauri/runs/run-4-v3.log`. The spike is back on 5.6.2. `src/main.tsx` now works for both versions: it reads the license state defensively and also reports the 3.x watermark element.

### Observed output (run-4-v3, trimmed)

```
[js] +0ms location.href=tauri://localhost
[js] +11ms assets=self-hosted
[js] +176ms csp: connect-src blocked data (disposition enforce)
[js] +183ms unhandledrejection: TypeError: Load failed
[js] +202ms onMount licenseManager=unreachable
[js] +284ms csp: img-src blocked blob (x8)
[js] +1016ms [t=1s] .tl-canvas=1200x768 display=block visibility=visible
[js] +1016ms [t=1s] watermark=["div.tl-watermark_SEE-LICENSE"] licenseGate=absent
[js] +4117ms [t=4s] watermarkEl=div.tl-watermark_SEE-LICENSE child=button title=made with tldraw text="" href=none rect=1096,728 100x36 visibility=visible display=flex opacity=1 pointerEvents=all btnOpacity=0.38 btnPointerEvents=none
[js] +4111ms [t=4s] shapes=1 editor.isDisposed=false
[js] +12016ms [t=12s] (same: canvas 1200x768, watermark present and visible, licenseGate=absent, isDisposed=false)
[js] +13017ms t=13s quit
```

The editor stays alive and visible at 1s, 4s, 7s and 12s. No `tl-license-expired` element. A watermark is shown. There is no "No tldraw license key provided!" log (see below).

### License code (node_modules/@tldraw/editor/src/lib/license)

`LicenseManager.ts` `getIsDevelopment`: any protocol other than `https:` or `vscode-webview:` counts as development. `tauri:` is development.

```ts
return (
	!['https:', 'vscode-webview:'].includes(window.location.protocol) ||
	window.location.hostname === 'localhost'
)
```

States (`LicenseManager.ts:37-42`): `pending | licensed | licensed-with-watermark | unlicensed | internal-expired`. There is no `unlicensed-production` state, no `LICENSE_TIMEOUT` and no timer. No key gives `getLicenseState` = `'unlicensed'`.

`LicenseProvider.tsx` hides the editor only for `internal-expired` (an expired internal tldraw license with a valid domain):

```tsx
if (licenseState === 'internal-expired') {
	return <div data-testid="tl-license-expired" style={{ display: 'none' }} />
}
```

An unlicensed build is never hidden. `Watermark.tsx` shows the watermark for `licensed-with-watermark` and `unlicensed`:

```tsx
if (!['licensed-with-watermark', 'unlicensed'].includes(licenseManagerState)) return null
```

In production (`!isDevelopment`) with state `unlicensed`, the constructor also calls `fetch(WATERMARK_TRACK_SRC)`. That does not happen here because `tauri:` is development.

### Watermark

- Rendered by `<Watermark />` inside the editor container (`TldrawEditor.tsx:636`).
- Element: `div.tl-watermark_SEE-LICENSE` with a child `button` (title "made with tldraw", no text, no href). The image is a CSS mask from a data URI.
- Position: bottom right, 96x32 plus padding (measured 100x36 at x=1096, y=728 in a 1200x768 window). Opacity 0.38.
- It is clickable. `onClick` calls `runtime.openWindow('https://tldraw.dev/?utm_source=dotcom&utm_medium=organic&utm_campaign=watermark', '_blank')`. With a hover device the button gets `pointer-events: all` after a 0.32s hover delay. Not tested: clicking it, and what `window.open` does in Tauri.
- The injected CSS says the watermark must stay visible and unobscured (license term).

### Other notes

- Install: `bun add` shows no peer warnings. `@tldraw/editor` 3.15.6 peers are `react ^18.2.0 || ^19.0.0` and `react-dom` the same, so React 19.3.1 is accepted.
- `bunx tsc -p .` passes with 3.15.6 and with 5.6.2.
- `editor.licenseManager` does not exist in 3.x (the manager is only in React context). The spike shows `licenseManager=unreachable`. The state is inferred from the DOM instead.
- `@tldraw/assets/imports.vite` and `getAssetUrlsByImport` work in 3.15.6 without changes.
- CSP: 3.x logs `connect-src blocked data` plus `unhandledrejection: Load failed` twice at startup (a `fetch` of a `data:` URL; not traced to a source line; the editor still works). `img-src blocked blob` appears 8 times, as in 5.6.2. Not tested with `blob:` or `data:` added to the CSP.
- Run note: when the app was not frontmost, WebKit throttled the page after about 7s, and the 12s check never ran. The valid run brought the app to the front. This happened with 3.15.6 only; the cause was not checked.
- Screenshot: not saved. The full-screen `screencapture` ran, but it showed the desktop and not the app window, and it contained unrelated private content, so it was deleted. The DOM measurements are the evidence.

### Conclusion

tldraw 3.15.6 with no license key keeps working in a release Tauri build. It shows a clickable "made with tldraw" watermark and never removes the editor. The 5s cutoff exists only in later versions (5.6.2 observed; the first version with it was not checked). Not tested: Windows, a valid key, the watermark click.
