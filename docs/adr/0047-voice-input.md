# Voice input

Status: accepted (2026-12-10).

Typing a long prompt about a board is slow, and words like "this box" or "move it there" lose what the user pointed at. Users want to speak to the Agent and point at things while they speak. The speech must stay on the machine.

**Decision:** an opt-in **Voice Recording** per Session. The webview captures the mic. A local helper program (`harness-voice`, Parakeet TDT v3 and Silero VAD) turns the audio into text. The core merges the words with the UI actions of the same time into a timeline. Each recording is kept as a **Voice Bundle** in the Session Directory, so a wrong transcript can be replayed and debugged later. The text goes into the prompt box for review. The user sends it.

Example: on a board, the user holds the voice key and says "make this bigger" while they select the box "Login". The words show in the prompt box while they speak. They release the key. The box holds "Make this bigger." with a small chip "selected rect" after it, where the action was. They press Enter. The Agent gets the text and the attachment `voice-timeline.md`:

```text
[00:00.0] "Make this bigger."
[00:00.6] → selected rect "Login" (#r1)
```

While recording, the prompt box does not change its height for voice. The editor is read-only (no caret) and shows the live text where the text will go: at the caret, else at the end. It is an inline node in the editor (`VoiceLiveNode`), so it has the font and line height of the editor text; it is never stored in a draft. Final words are solid, words that can still change are dimmed, and each UI action is a small chip between the words (short text; the hover shows the full text). The live channel has no word times, so the place of a chip is found this way: an action that comes while an utterance still has live text (after it started, before the VAD heard its speech end) goes after the words shown at that moment (after fewer, if the text has fewer words later). Any other action goes between utterances, after those that started before it. The full text says what the timeline will say: `describeVoiceAction` in `@harness/api` is a copy of the core's `describe_action`, word for word (a test pins the shared cases). A panel closed and another opened within 100 ms are one action, `panel.switch` (`switched panel "Files" → "Side chats"`). When the editor had text before, the spoken part has a dashed underline until the stop. With no words yet, the placeholder says "Starting the mic…", then "Listening… talk now.".

The footer row shows the status in place of the model and mode pickers, so no new line comes in: "Esc cancels" while the mic starts; a red dot, the time and what is active (the panel, the selection: an optional `current()` of an action source) while recording; "No sound from the mic." when the mic is silent (a level under 0.002 for 1.5 s, with no speech start and no live text in that time, and not while the VAD hears speech: a very quiet mic can still give words); "Finishing…" while it stops. The box border is red while recording. Escape cancels: the box is as it was before, and the footer says "Recording cancelled" for 2 s. Escape while it stops, or a prompt box that closes, also ends it without text: it sends `VoiceCancel`, or `VoiceDiscard` when `VoiceStop` was sent already.

At the stop, the live text becomes normal editable content where it was, with the caret after it: the lines of the timeline in order (`VoiceStopped.items`), so the words are those the Agent gets (fillers left out) and each action is a chip (`VoiceActionNode`) where the timeline puts it, after the word that started before it. Words join with single spaces; a chip has a space before it and a margin after it. Without timeline lines (an older core) the text goes in. One undo step takes the whole recording out (words and chips). A chip has no text: the message text has only the words, and the Agent gets every action, with ids, in `voice-timeline.md`. A chip is stored with a draft (its kind and text, no ids; an older draft's recording id and action line are ignored). A stored draft the build cannot read stays stored until the user writes in the box. Backspace removes a chip like any token; that changes nothing in what is sent: the Agent always gets every recorded action, and the user cannot deselect one. The ids of the stopped recordings wait in the box until a message takes them; when the user empties the editor (no text and no chip left), they are discarded. Sending waits while a recording runs. Problems use the error line of the prompt box: "No speech was heard.", or "Harness has no mic access." with where to allow it and an "Open System Settings" button (the opener scope allows that one page, `x-apple.systempreferences:…Privacy_Microphone`, besides web, mail and tel links). The sent message shows a voice card in its bubble ("Show timeline": one row per sentence or action, with its time), rendered from `TurnStarted.voice_timelines`; it hides the `voice-timeline.md` chip. An older message without that field shows the chip.

## Scope (v1)

- Apple Silicon only. The helper uses ONNX Runtime on aarch64. On an Intel Mac, `GetVoiceStatus` says `Unsupported` and Settings says voice is not available.
- Off by default. Turning it on in Settings downloads about 700 MB (the helper and two models). Settings shows the size before the user agrees.
- Only in an existing Session. No recording starts a Session.
- The transcript goes into the editor, never straight to the Agent.

## Why a helper process

Same reasons as the Embed Helper (ADR 0037):

- ONNX Runtime and the models add about 700 MB and native code. The app download stays small, and a user who never turns voice on never gets them.
- A crash or a hang in native code cannot take down the core. The core restarts the helper once. A second crash in a row shows `Failed` in Settings.
- The helper runs under `nice`, and stops after 10 minutes without a recording, so its memory is freed.

The protocol is JSON lines on stdio (`crates/harness-voice-helper/src/protocol.rs`): `load`, `start`, `audio` (base64 PCM), `stop`, `cancel` in; `ready`, `decision`, `stopped`, `error` out. One helper serves all recordings, keyed by recording id.

`crates/harness-voice` holds the logic without models: the segmenter, typed `Decision`s, language detection, the timeline, the bundle files and the replay diff. Its tests run on scripted audio, with no models. The segmenter keeps only the audio it can still read (the open utterance, or the look-back of the next onset and pre-roll), so a long recording does not grow the helper's memory.

The final pass: each utterance is decoded alone when it closes, and a short one alone is often misheard (after a pause, "in Linear" came out as "And then yeah."). So closed utterances are grouped into pieces of at most `pass_max_ms` (25 s, from the first one's start to the last one's end), and a piece of two or more is decoded again as one. A pass with no text gives no decision, so the finals stay. Its `pass` decision replaces the finals of those utterances in the editor text and the timeline (`timeline::heard`). A piece is decoded when the next utterance does not fit, so the stop waits for the last piece only. The live text shows the finals; the text can change at the stop. A `recording.json` from before has no `pass_max_ms`: it reads as 0 (no pass), so a replay of an old bundle with its settings stays the same.

Hotwords are short labels on screen. Made-up names (a run of 8+ letters and digits mixed, or more digits than letters, like `html-mxf36rqiuirg.html`) are left out: nobody says them, and as hotwords they made the model hear them in place of whole sentences.

## Capture in the webview

Exploration `docs/explorations/2026-12-10-voice-webview.md`:

- `AudioContext({ sampleRate: 16000 })` and an AudioWorklet (a same-origin file, allowed by the CSP) post 100 ms chunks of signed 16-bit PCM.
- The host allows the mic only while the Voice setting is on (`mic.rs`, read at each request). Everything else (camera, screen) is denied. Html frames and App iframes are cross-origin and have no `allow="microphone"`, so WebKit blocks them first.
- The audio clock can run behind `performance.now()` (a stall when a Bluetooth route switches). The Frontend maps each UI action to audio time through `AudioContext.getOutputTimestamp()`, read again with each chunk. It sends the clock readings with `VoiceStop`, and the bundle keeps them.

## Two channels: live text and the Session Log

- **Live channel (ephemeral).** The host command `voice_start` takes a Tauri Channel of `VoiceLive`: `Vad`, `Partial`, `Final` and `Error`. It is never logged. The channel belongs to the webview (`subscriptions.rs`): a reload or a closed window cancels a recording that still runs.
- **Audio.** The host command `voice_audio` takes the raw bytes as the request body (no JSON, no base64 on the webview side) and the headers `x-recording-id` and `x-first-sample`. The core fills a gap with silence and drops an overlap. A gap is at most 60 s (`MAX_GAP_SAMPLES`): a chunk that says it starts later goes right after 60 s of silence, and `decisions.jsonl` gets a host error for it. The helper gets each chunk with the sample where the core put it, in the same order, and places it the same way (it also caps a gap, so a bad request cannot make it fill any size). So `audio.wav` holds exactly the samples the helper decoded.
- **Session Log.** One Event per stopped recording: `VoiceRecorded { recording_id, surface, duration_ms, utterances, words, actions, model_id }`. Counts only, never the words. The text reaches the log only when the user sends it, as `TurnStarted.text`. `TurnStarted.voice` lists the ids of the recordings a prompt carried, and `TurnStarted.voice_timelines` what the Agent got of each: `{ recording_id, duration_ms, words, actions, items: [{ t_ms, kind: speech|action, text, action_kind?, action? }], more }`, at most 200 rows of 400 characters (ADR 0021: optional, left out when empty). An older build reads `VoiceRecorded` as `Unknown` and a `TurnStarted` with these fields as before.

Commands (`api/command.rs`):

- `VoiceStop { session_id, recording_id, actions, clock }` returns `VoiceStopped { recording_id, text, items }`. `actions` are the UI actions in audio ms. `clock` is how the window mapped its clock. `items` are the lines of the recording's `timeline.md`, which the stop puts in the editor; an action's `action` is its line in `actions.jsonl`. A second `VoiceStop` while one runs is a `conflict` and changes nothing. A recording cancelled or discarded while it stops keeps that outcome: the stop fails and logs nothing.
- `VoiceCancel` (no text, outcome `cancelled`) and `VoiceDiscard` (the user threw the text away, outcome `discarded`).
- `Prompt.voice_recording_ids`: each recording's `timeline.md` goes with the prompt as the attachment `voice-timeline.md`, and its outcome becomes `sent` with the Turn id and `seq`.
- `GetVoiceStatus` returns `VoiceStatus { state, installed, download_bytes }`. `state` is `Off`, `Unsupported`, `Downloading { done, total }`, `Ready` or `Failed { error }`.
- `RemoveVoiceDownloads` deletes the helper and the voice models. It fails while voice is on.

Settings: `AppSettingKey::Voice` (`voice.json`), `VoiceSettings { enabled, keep_audio_days, vad_silence_ms, hold_key, words }`. Missing fields take defaults: off, 30 days, 700 ms, no hold key, no words.

The word list (`words`, Settings › Voice › Your words): names and terms the model gets wrong, like "Turso". Each recording gets them first in its hotwords and keeps them in `recording.json` `words`. At the stop, a near match becomes the list word in the editor text and the timeline, with a `word_fix` decision: spelling within 0.25 (normalized edit distance) and the same consonants (one may differ from four on), or the same word in other case. A list word under 5 letters gets case fixes only (else "note" → "Nate"). A fix never spans two utterances, and the list word's own punctuation replaces the heard word's. Example: "Tirso", "torso", "turso" → "Turso", but not "turbo". A hotword alone (strength 1.0) fixed 1 of 5 test sentences; with the fix, 5 of 5.

While the mic gives only exact zeros, the prompt box says "Starting the mic…" (`micLive` in the voice model): AirPods give about 2 s of zeros while macOS switches them to headset mode. Any other mic gives room noise from the first chunk. After 3 s of zeros it counts as live, with the "no sound" hint.

## The Voice Bundle

`<session dir>/voice/<recording id>/`, id `rec_<uuid v7>`:

| File              | What                                                                                                                                                                |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `recording.json`  | version, ids (Session, Thread), surface, start time, hotwords, labels on screen, the pipeline config, models and runtime, input device, clock, audio facts, outcome |
| `audio.wav`       | the audio, 16 kHz mono 16-bit, as decoded                                                                                                                           |
| `decisions.jsonl` | every `Decision` of the helper (VAD, partials, finals with word times, merges), in order                                                                            |
| `actions.jsonl`   | the UI actions the Frontend sent                                                                                                                                    |
| `timeline.md`     | words and actions by time: what the Agent gets                                                                                                                      |

`harness-voice replay <bundle>` runs the audio through the pipeline again with the recorded config and models and diffs the decisions. Exit 0 means the same result. `harness voice replay <session> <recording>` does the same from the app's own binary: it finds the data dir, the downloaded helper and the models (`harness-tauri/src/voice_cli.rs`); `harness voice list <session>` lists the recordings. `decisions.jsonl` also gets the errors the core saw (the helper refused a request or exited) as `error` decisions with a `msg` that starts with `host: `; a replay skips them. How to debug with all of this: `docs/debugging.md`.

The outcome is open until the user sends or discards the text. `sent` is never overwritten. When the app quits during a recording, the outcome is `failed` with "the app quit while recording", and the helper is stopped before the core's other helpers.

## Retention: a deliberate exception

The rule is that stored data is never deleted (AGENTS.md). Audio is the exception, because it is large and personal:

- `keep_audio_days` (default 30; `null` keeps audio forever). At start and once a day the core deletes `audio.wav` of recordings that started before that.
- Only `audio.wav` goes. The JSON files and `timeline.md` stay. `recording.json` gets `audio.pruned_at_ms`, so a later debug knows why the audio is missing.
- Deleting a Session deletes its bundles with its folder, as before.

## Privacy

- No audio and no text leaves the machine. The helper has no network code. The only downloads are the helper and the models, pinned by URL and sha256, once, when the user turns voice on.
- The app's logs (stderr and `<data dir>/logs/harness-YYYY-MM-DD.log`, 7 days kept) and the helper's stderr hold ids, counts, times and errors, never transcript text.
- Fixtures and tests use made-up speech (`crates/harness-voice/tests/fixtures/en-commands.wav`) and made-up Sessions.

## Code

- `harness-core/src/voice/`: `install.rs` (pins, download, the `models/` folder shared with the Embed Helper by model family), `helper.rs` (the child process), `bundle.rs` (a running recording and its files), `retention.rs`.
- `harness-core/src/host/voice.rs`: follows the Voice setting (install, start, stop the helper, as `host/semantic.rs`), the recordings, stop, shutdown. `host/dispatch/voice.rs`: the Commands and `Harness::voice_start`, `voice_audio`, `voice_release`.
- `harness-tauri`: `voice_start`, `voice_audio`; `subscriptions.rs` tracks recordings per webview; `mic.rs`.
- `packages/api`: `Transport.voiceStart`/`voiceAudio` (optional), `SessionApi.voiceStart`, `voiceAudio`, `voiceStop`, `voiceCancel`, `voiceDiscard`, the `prompt` argument `voiceRecordingIds`, and `HarnessClient.getVoiceStatus`/`removeVoiceDownloads`. The browser mock plays scripted made-up speech.

## Not in v1

- Intel Macs, other OSes.
- Voice in the Quick Overlay, and starting a Session by voice.
- Sending without review.
