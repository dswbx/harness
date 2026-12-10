# Voice + actions spike (Parakeet TDT v3)

Local speech-to-text with NVIDIA Parakeet TDT 0.6B v3, merged with UI actions (clicks, drags, edits, selections, panel switches) into one ordered timeline. Not part of harness. Protocol and design: [SPEC.md](SPEC.md).

## Run

```bash
cd spikes/voice-parakeet
scripts/download-models.sh            # ~1.1 GB into models/ (gitignored)
cd server && cargo build --release && target/release/voice-parakeet-server serve   # :7381
cd ../web && bun install && bun run dev                                            # :1441
```

Open http://localhost:1441 in Chrome (mic access needs a real browser). Pick "Microphone" or a sample file, press Record (or hold Space), then click, drag, edit and select while you talk.

No models? `bun mock-server.ts` in `web/` fakes the server.

CLI (same binary):

```bash
server/target/release/voice-parakeet-server transcribe samples/mixed.wav [--hotwords "Signup flow,Database"]
server/target/release/voice-parakeet-server stream samples/en-commands.wav [--speed 4]
```

Flags: `--provider cpu|coreml`, `--eou` (load the EOU model, off by default), `--energy-vad`. Samples come from `scripts/make-samples.sh` (macOS `say`).

## Parts

- `server/` (Rust, `parakeet-rs` 0.5.0, axum): Silero VAD → utterances (1 s pre-roll, speech onset refined from signal level), TDT v3 int8 for partials and finals, optional Parakeet EOU 120M, `whatlang` for language per utterance and per sentence, hotword boosting, WAV + event log per recording in `recordings/`.
- `web/` (React, Vite, Tailwind): mic or sample file through an AudioWorklet at 16 kHz, mini chat (panels, rows, text), mini canvas (select, drag, edit label, color, delete, hover dwell), action recorder, timeline merge, agent Markdown output, label fix.

## Results (M4 Pro, CPU, int8 model)

Tested with TTS samples, in the browser with sample files, and with a real microphone (by the user; English and German).

| Feature | Result |
|---|---|
| Accuracy | English and French samples exact. German: 1 wrong word. |
| Speed | Model load 0.8 s. Final decode 40–120 ms for 1–8 s of audio (RTF ~0.015). |
| Live text | Partial every 500 ms, decode 35–75 ms. Re-decoding the open utterance is fast enough; no second model needed. |
| End detection | Silero VAD: final 700 ms after speech ends (setting), arrives ~50 ms later. VAD costs 0.3 ms per 32 ms frame. |
| EOU model | Weak. Fired 2 of 5 times in a pause test, 1–2.5 s late. English only: on German mic audio it produced nonsense. Off by default; VAD is enough. |
| Language switch mid-sentence | Works. `mixed.wav` "Move this box to the right. Und mach die Schrift bitte etwas größer. Then delete the old note." came out exact, sentences tagged eng / deu / eng. |
| Language detection | Good on full sentences. Unreliable under ~20 letters ("This one." → eng 55%). Marked unreliable below 20 letters or 50% confidence, shown as `eng?`. |
| Hotwords | Fix joined words: "Signupflow" → "Signup flow" with on-screen labels boosted. |
| Word timestamps | 80 ms steps. TDT puts the first word after a pause ~300 ms too early (also on whole files), and Silero fires 0–350 ms late. Fixed by finding the onset from the signal level (≤500 ms before the VAD start) and clamping word starts to it. Checked on mic audio: onset 1.48 s, matches the level jump. |
| Pre-roll | With 200–800 ms of audio before speech, TDT sometimes dropped a word ("Kannst du" → "Kannst"). From 1 s on it was stable in every test. |
| Long speech | Utterances close at 25 s at the quietest spot of the last 2 s, so a cut lands between words. Partial decode grows to ~300 ms at 25 s. |
| Filler words | Parakeet writes "uh", "äh". Kept in the transcript and timeline, removed from the agent output. |
| Action merge | Hover, select, text select, label edit, color, drag, panel switch all landed in the correct place between words. |
| CoreML | Slower than CPU (220–390 ms vs 118 ms, 3.5 s load). Use CPU. |

## Known issues

- Label fix is a simple fuzzy match. It can still suggest wrong labels; hotwords do most of the work.
- No resampling: the client must send 16 kHz.
- One recording at a time per server. Several sessions at once were not tested.
- Hotwords only help words on screen. "Signup flow" without hotwords came out as "Cygnut flow" in a long sentence.
- Input latency (mic → AudioContext, ~10–20 ms) is not subtracted from action times. Small next to the 80 ms word steps.
