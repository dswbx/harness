# Voice input: mic capture in the WKWebView

2026-12-10. macOS 26.7.3 (Apple Silicon), Tauri 2.12.5, wry 0.57.1, debug app bundle (`tauri build --debug --bundles app`, ad-hoc signed, hardened runtime). Plan: `~/.agents/plans/2026-12-10-harness-voice-mode.md` (phase P0). Spike: `spikes/voice-parakeet/`.

Question: can the app's webview capture the mic at 16 kHz with an AudioWorklet, under the app's CSP, with a clock we can map UI actions to? And are Html frames kept away from the mic?

## Setup

- `Info.plist`: `NSMicrophoneUsageDescription`. `Entitlements.plist`: `com.apple.security.device.audio-input` (confirmed in the built bundle with `codesign -d --entitlements -`).
- `crates/harness-tauri/src/mic.rs`: `Builder::on_permission_request` handler. Microphone: allow only while voice is on (env `HARNESS_VOICE=1` until the Voice setting exists). Everything else: deny. Without a handler wry grants every media request (`wry_web_view_ui_delegate.rs`, `requestMediaCapturePermission` → `Grant`).
- Html frames (`frame_response()`) send `Permissions-Policy: microphone=(), camera=(), display-capture=()`.
- A throwaway page (`app/public/voice-test/`, removed after the test) loaded instead of the app (env `HARNESS_VOICE_TEST`). It ran: `AudioContext({sampleRate:16000})`, `audioWorklet.addModule` with a same-origin file, `getUserMedia` (echo cancellation, noise suppression and AGC off), a worklet that posts 100 ms s16le chunks with `currentFrame`, `getOutputTimestamp()` before and after, and a sandboxed `harness-frame://localhost/` iframe that asks for the mic.

## Observed

- 16 kHz context works: `sampleRate 16000`, state `running`, `baseLatency 0.008`. The worklet `sampleRate` is 16000; the input device runs at 48 kHz and WebKit resamples.
- The worklet loads under `script-src 'self'` as a same-origin file.
- `getUserMedia` works in the main window. The track is `live`, not muted. Device: AirPods (48 kHz). `enumerateDevices` lists all inputs (AirPods, monitor, webcam, MacBook Pro Microphone) after the grant. `permissions.query({name:"microphone"})` is `granted`.
- Chunks arrive with no frame gaps (58 chunks, `firstFrame` continuous).
- **First run was all zeros** (`peakRms 0`) although the stream was live and the macOS mic indicator showed. The second run had real audio (peak RMS 0.15). The first second of the good run was near silent (0.0014) too.
- **The audio clock runs behind wall time:** run 1: 3.624 s of context time in 4.003 s of `performance.now()`. Run 2: 5.800 s in 6.010 s. With AirPods, `outputLatency` was 0.16 s in run 1 and 0.005 s in run 2.
- The Html frame (`harness-frame:`, `sandbox="allow-scripts"`) gets `NotAllowedError`. The permission handler was not called for it: WebKit's default Permissions Policy blocks the cross-origin frame first.
- Deny path: started without `HARNESS_VOICE=1`, the handler logged `webview="main" kind=Microphone response=Deny`, and the page got `NotAllowedError`.

## Assumed / unverified

- The silent first run is a Bluetooth route switch (AirPods going to headset mode) or the first TCC grant landing while the stream starts. Not confirmed. The built-in mic was not tested.
- The clock gap is a stall when the stream starts (route switch), not a steady rate difference. Not confirmed over a long recording. Either way, action times must map through `getOutputTimestamp()` refreshed per chunk, never `performance.now()` alone.
- App iframes (`http://localhost:*`, `WEB_SANDBOX` without `allow="microphone"`) should be blocked the same way as Html frames (cross-origin, no `allow`). Not tested.
- The handler gets only the webview label, not the frame or origin (Tauri 2.12 / wry 0.57). If WebKit ever forwards a frame's request, the handler cannot tell it from the main page.

## Consequences for the plan

- Webview capture is a go. No native-rate fallback needed for 16 kHz.
- The kit must detect a silent stream (for example peak RMS below 0.002 for 1.5 s) and show a hint (device, permission), and keep recording.
- Store the clock samples (`getOutputTimestamp` pairs) in the Voice Bundle so a later debug can see stalls.

## Open questions

- Long recordings (5 min) with AirPods and the built-in mic: does the clock drift or only stall at the start?
- Does switching the input device during a recording end the track or keep it `live` with silence?
- App iframes: confirm `NotAllowedError`.
