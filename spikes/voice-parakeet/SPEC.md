# Voice + actions spike (Parakeet TDT v3)

Goal: test local speech-to-text with Parakeet TDT 0.6B v3 for a future harness voice mode. Test: speaking, live partial text, end-of-utterance detection, language detection, word timestamps, and merging speech with UI actions (clicks, drags, edits, selections, panel switches) in the correct order.

Not part of harness. Standalone. Not in the bun or cargo workspaces.

## Layout

- `server/`: Rust (standalone crate, own `[workspace]`). axum HTTP + WebSocket on `127.0.0.1:7381`. Runs the models. Also has a CLI mode to transcribe a WAV file.
- `web/`: Vite + React 19 + TypeScript + Tailwind v4, dev server on port 1441. Proxies `/ws` and `/api` to `127.0.0.1:7381`. Dark mode.
- `models/`: downloaded model files (gitignored). `scripts/download-models.sh` fetches them.
- `samples/`: test WAV files made with macOS `say` (16 kHz mono). Served by the server at `/api/samples/<name>`; list at `/api/samples`.
- `recordings/`: each session's audio as WAV plus `<id>.json` with all server events (gitignored).

## Clock

All times are **milliseconds of audio time** since the first sample the client sent in this recording (`sample_index / 16`). Server and client use the same clock. The client converts UI action times (performance.now) to audio time (see web notes).

## WebSocket protocol: `/ws`

One recording per `start`/`stop` pair. Connection can stay open across recordings.

Client → server:

- Text JSON `{"type":"start","sampleRate":16000,"source":"mic"|"file","partialIntervalMs":500,"vadSilenceMs":700,"hotwords":string[],"hotwordAlpha":number}`. `hotwords` (optional): labels visible on screen (element labels, panel names). The server boosts them in TDT decoding (`ParakeetTDT::set_hotwords`). Empty or missing = no boosting. The UI has a checkbox "Boost on-screen labels" (default on) and sends the current labels at each start.
- Binary frames: raw little-endian `f32` mono PCM at 16 kHz, contiguous, any frame size (client sends ~20-100 ms per frame).
- Text JSON `{"type":"stop"}`: flush, finalize the open utterance (endReason `"stop"`), then send `stopped`.

Server → client (all text JSON):

- `{"type":"ready","tdt":"parakeet-tdt-0.6b-v3","eou":true|false,"vad":"silero"|"energy"}`: sent on connect.
- `{"type":"vad","speaking":true|false,"tMs":number}`: speech starts / ends according to the VAD.
- `{"type":"partial","utt":number,"startMs":number,"text":string,"words":Word[],"decodeMs":number,"audioMs":number}`: live text for the open utterance. Sent every `partialIntervalMs` while speech is going on and new audio has arrived. Replaces the previous partial for the same `utt`. `audioMs` = length of audio decoded.
- `{"type":"eou","tMs":number,"source":"eou-model"}`: end-of-utterance predicted by the EOU model (if loaded). Informational, so the UI can compare it with VAD ends.
- `{"type":"final","utt":number,"startMs":number,"endMs":number,"text":string,"words":Word[],"lang":Lang|null,"segments":{"text":string,"lang":Lang|null}[],"decodeMs":number,"endReason":"vad"|"eou"|"stop"}`: utterance finished. Text is final.
- `{"type":"stopped","id":string,"totalMs":number,"wav":string}`: recording ended, saved.
- `{"type":"error","message":string}`

```ts
type Word = { w: string; startMs: number; endMs: number }; // absolute audio ms
type Lang = { code: string; name: string; confidence: number }; // code: ISO 639-3, e.g. "eng", "deu"
```

`segments`: the final text split into sentences (on `.?!`), each with its own detected language, to see mixed-language speech.

## HTTP

- `GET /api/samples` → `string[]` of file names in `samples/`.
- `GET /api/samples/:name` → the WAV file.
- `GET /api/health` → `{ ok: true, models: {...} }`.

## Web app

Top bar: record button (click to toggle, or hold Space when focus is not in a text field), source select (Microphone or a sample file), mic level meter, VAD state dot (speaking / silent), small stats (last partial decode ms, last final decode ms, real-time factor).

Main area, two halves:

1. **Mini chat** (left): a tab bar with panels `Changes`, `Files`, `Tasks`. Each panel has a few clickable rows (select one) and a paragraph of text you can select with the mouse. A fake chat message list with selectable text.
2. **Mini canvas** (right): absolutely positioned elements (rects, notes, text) with labels such as "Login", "API notes", "Signup flow", "Database". Click to select (shift for multi). Drag to move. Double-click to edit the label inline. Small color buttons to change color of selected. Delete key removes selected.

Recorded actions (only while recording), each `{ tMs, kind, target, detail }`, `target = { id, label, type }`:

- `panel.open` (tab switch), `row.select`, `text.select` (debounced 300 ms, text + where), `message.select`
- `el.select`, `el.deselect`, `el.move` (one event per drag: from → to, at drag start time, plus `endMs`), `el.edit` (before → after, one per edit session), `el.color`, `el.delete`, `el.hover` (pointer stays on an element ≥ 400 ms; one event per dwell)

Transcript area (below or side):

- Live line: finalized utterances in normal color + current partial dimmed.
- Utterance list: text, language badge(s) per segment, end reason, decode time, VAD end vs EOU time.

**Timeline** panel: words and actions merged by time. Each action is placed after the last word whose `startMs <= action.tMs`. Show words as text and actions as colored inline chips. Hover a word to see its time.

**Agent output** panel: the Markdown the agent would get, like:

```md
[00:01.2] "make this" → selected rect "Login" (#r12)
[00:02.0] "bigger and move it next to"
[00:03.4] → moved #r12 (+240, 0)
[00:04.1] "this note" → hover note "API notes" (#n7)
```

Group words between actions into one quoted line; start a new line at each action.

**Label fix** (simple): after a final, fuzzy-match words / 2-word phrases in the transcript against element labels on screen (normalized Levenshtein ≤ 0.34). Show suggested replacements in the agent output (e.g. `"log in" → "Login"`).

Debug: a raw event log (collapsible) with all server messages.

### Audio capture and clock mapping (web)

- `new AudioContext({ sampleRate: 16000 })`. AudioWorklet that posts `Float32Array` chunks plus the `currentFrame` of the chunk's first sample. Main thread forwards samples as binary WS frames.
- Recording start: remember `startFrame` = currentFrame of the first sent sample. Audio ms of any sample = `(frame - startFrame) / 16`.
- Action time: map `performance.now()` to context time with `ctx.getOutputTimestamp()` (`{contextTime, performanceTime}` pair, refresh it on each worklet message): `ctxTime = ts.contextTime + (now - ts.performanceTime)/1000`; `tMs = (ctxTime * 16000 - startFrame) / 16`. Fall back to `performance.now() - perfAtStart` if not available. Show which method is used.
- File source: fetch WAV from `/api/samples/:name`, `decodeAudioData`, play through `AudioBufferSourceNode` → worklet (and to speakers). Same path as mic. Stop the recording automatically when the file ends (+1 s).
