# Debugging a user's issue

A guide for agents. A user reports a problem, for example "Session X, recording Y: the word Z is wrong". This page tells you where the data is, how to read it, and what to look at first.

## The rule: debug in place

- Read the user's files where they are. Do not copy them.
- Never put real audio, transcripts, prompts, titles, paths or other Session content into the repo: not in fixtures, tests, docs, commit messages or PR text. AGENTS.md has the same rule.
- Scratch output (a converted file, a script, a log excerpt) goes to a temp dir, for example `mktemp -d`, never into the repo.
- To turn a real problem into a test, make the same case again with made-up data. For voice: record or synthesize made-up speech and make a bundle with `harness-voice bundle <wav> <out dir>` (see `crates/harness-voice/tests/fixtures/`).

## Data dirs

The app keeps all its data in one data dir (`crates/harness-core/src/host/boot.rs`, `default_data_dir`):

| Build                             | Data dir         |
| --------------------------------- | ---------------- |
| Installed app (release)           | `~/.harness`     |
| `bun run dev` (debug build)       | `~/.harness-dev` |
| Any build with `HARNESS_HOME` set | `$HARNESS_HOME`  |

Ask the user which one, or look for the Session id in both.

What is in a data dir:

| Path              | What                                                                                    |
| ----------------- | --------------------------------------------------------------------------------------- |
| `sessions/<id>/`  | One Session Directory per Session (below)                                               |
| `logs/`           | App log files, `harness-YYYY-MM-DD.log` (below)                                         |
| `quick/<id>/`     | The folder the Harness made for a Quick Session (its Workspace, not its data)           |
| `models/`         | Downloaded models: the voice models and the search embedding model                      |
| `runtimes/voice/` | The downloaded voice helper, `<version>-<arch>/harness-voice`                           |
| `search/`         | The Search Index (a cache, can be rebuilt)                                              |
| `*.json`          | App settings, one file per key (for example `voice.json`, `search.json`, `agents.json`) |

## Find a Session

By id: `<data dir>/sessions/<id>/`.

By title: each Session Directory has `session.json` with `id`, `title`, `folder` (the Workspace), `agent`, `frontend_id` and `created_ms`.

```sh
grep -l '"title": ".*board' ~/.harness/sessions/*/session.json
jq -r 'select(.title | test("board"; "i")) | "\(.id)  \(.title)"' ~/.harness/sessions/*/session.json
```

## The Session Directory

`<data dir>/sessions/<id>/`:

| Path              | What                                                                  |
| ----------------- | --------------------------------------------------------------------- |
| `session.json`    | The Session's metadata (`session/meta.rs`)                            |
| `log.jsonl`       | The Session Log: everything that happened, one Event per line (below) |
| `voice/<rec id>/` | One Voice Bundle per Voice Recording (below)                          |
| `attachments/`    | Prompt attachments and note images                                    |
| `frontend/`       | Files a Frontend keeps (for example `canvas.json`, the canvas board)  |
| `panels/`         | File-backed Panels the Agent writes                                   |
| `state.json`      | The Shared State                                                      |
| `note.md`         | The Session Note                                                      |
| `apps/`           | Apps the Agent builds                                                 |
| `plans/`          | Plans exported from the editor                                        |

Most of these exist only once something was written.

## The Session Log (`log.jsonl`)

One JSON object per line (`api/event.rs`):

```json
{
   "v": 1,
   "seq": 42,
   "session_id": "s-1",
   "thread_id": "t-main",
   "ts_ms": 1796897730000,
   "kind": { "type": "TurnStarted", "turn_id": "turn-7", "text": "...", "voice": ["rec_0193..."] }
}
```

- `seq` counts up from 0 in each Session. `ts_ms` is the wall clock (Unix ms).
- `kind.type` is the Event kind: `TurnStarted`, `AgentMessageChunk`, `ToolCall`, `TurnEnded`, `Error`, `VoiceRecorded`, and more. A kind this build does not know reads as `Unknown`.
- The Agent's own messages and tool calls are in the log, so you can see what the Agent did with a prompt.

Useful queries:

```sh
L=~/.harness/sessions/<id>/log.jsonl
jq -c 'select(.kind.type == "TurnStarted") | {seq, turn: .kind.turn_id, voice: .kind.voice}' "$L"
jq -c 'select(.kind.type == "VoiceRecorded") | {seq, ts_ms, kind}' "$L"
jq -c 'select(.kind.type == "Error")' "$L"
```

How voice links to the log:

- `VoiceRecorded { recording_id, surface, duration_ms, utterances, words, actions, model_id }`: one per stopped recording. Counts only, never the words.
- `TurnStarted.voice`: the ids of the recordings that a prompt carried. `TurnStarted.text` is the text the user sent (they may have edited it).
- `TurnStarted.voice_timelines`: per recording, the rows the Agent got (`items`), with `words` and `actions`. Older logs do not have it.
- In the other direction: `recording.json` `outcome` has `turn_id`, `thread_id` and `seq` of that `TurnStarted`.

## The Voice Bundle

`<data dir>/sessions/<id>/voice/<rec id>/` (ADR 0047, code in `crates/harness-voice/src/bundle.rs`). Ids are `rec_<uuid v7>`, so sorting by name sorts by start time.

| File              | What                                                                                                      |
| ----------------- | --------------------------------------------------------------------------------------------------------- |
| `recording.json`  | Facts about the recording. Changes when the outcome changes.                                              |
| `audio.wav`       | 16 kHz mono 16-bit: exactly the samples the helper decoded. Deleted after `keep_audio_days` (default 30). |
| `decisions.jsonl` | Every decision of the pipeline, in order, with its reason                                                 |
| `actions.jsonl`   | The UI actions the Frontend sent, one per line                                                            |
| `timeline.md`     | Words and actions by time: what the Agent got as `voice-timeline.md`                                      |

`recording.json` fields:

- `id`, `session_id`, `thread_id`, `surface` (`chat`, `canvas`), `started_at_ms` (Unix ms of the first sample).
- `app` (app version) and `helper` (helper version, or `local (<path>)` for a dev helper).
- `models`: speech model id and file sha256, VAD id and sha256 (`energy` means the Silero model did not load). `runtime`: ONNX Runtime version, provider, threads.
- `settings`: every number of the pipeline (`PipelineConfig` in `crates/harness-voice/src/config.rs`): VAD thresholds, `preroll_ms`, `vad_silence_ms`, `max_utt_ms`, `hotword_alpha`, `pass_max_ms` (final pass, 0 = off), and more.
- `hotwords` (words the speech model was told to prefer) and `labels` (labels on screen at the start, with element ids).
- `input`: `format`, `sample_rate`, `channels`, `device` (the mic name, if the browser gave one).
- `clock`: how the window mapped its clock to audio time: `method`, `start_frame`, `perf_at_start` and `samples` (pairs of audio context time and `performance.now()`).
- `duration_ms`.
- `outcome`: `state` is `sent` (with `turn_id`, `thread_id`, `seq`), `cancelled`, `discarded` or `failed` (with `error`). No outcome means the text was never sent or thrown away (or the app crashed). The attachment the Agent got is in `attachments/` (path in `TurnStarted.attachments`).
- `audio`: `bytes`, and `pruned_at_ms` when retention deleted `audio.wav`.

`decisions.jsonl`: one decision per line, field `k` is the kind. `t` is always the audio ms when it was decided (ms since the first sample).

| `k`         | Meaning and reason fields                                                                                                                                                                                  |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vad`       | Speech started or stopped at `at`. `p` is the speech probability of the frame that decided it.                                                                                                             |
| `open`      | Utterance `utt` opened. `vad_start`, the refined `onset` and `onset_why`. Decoding starts at `preroll_from`.                                                                                               |
| `partial`   | Live text of the open utterance, decoded from `from` to `to` in `decode_ms`.                                                                                                                               |
| `close`     | Utterance closed. `why`: `vad` (silence of `vad_silence_ms`), `stop` (the user stopped) or `max` (reached `max_utt_ms`, cut at the quietest spot in `cut_window`). Also `speech_end`, `silence_ms`, `cut`. |
| `final`     | Final text of an utterance, decoded from `start` to `end`. `words` with start `s` and end `e`; `clamped` means the start was moved to the speech onset.                                                    |
| `pass`      | The final pass: utterances `utts` decoded again as one piece, `from` to `to`. Its `text` and `words` replace their finals in the editor text and `timeline.md`.                                            |
| `lang`      | Language per sentence: ISO 639-3 `code`, `conf`, `reliable` and `why`.                                                                                                                                     |
| `merge`     | Where the timeline put action number `action` (line in `actions.jsonl`, from 0): `after` a word, by `rule`.                                                                                                |
| `label_fix` | Words `from` sound like the label `to` on screen; the timeline uses the label.                                                                                                                             |
| `word_fix`  | Words `from` became `to`, a word of the user's word list (`recording.json` `words`), in the editor text and `timeline.md`. `dist` is the spelling distance.                                                |
| `filler`    | A filler word (for example "um") left out of the Agent's text.                                                                                                                                             |
| `error`     | Something failed. `msg` names the step. A `msg` that starts with `host: ` came from the app, not the pipeline: the helper refused a request or exited.                                                     |

`actions.jsonl`: `{t_ms, end_ms?, kind, target: {id, label, type}, detail, text?, perf_ms}`. `t_ms` is audio ms, `perf_ms` the window's `performance.now()` when it happened.

Example: the user said "make this bigger" and selected the box "Login" at 0.6 s. Expect a `final` with the words, an action with `t_ms` about 600 and `kind` `el.select`, a `merge` with `after` the word "this", and in `timeline.md` the line `→ selected rect "Login" (#r1)` after "Make this".

## `harness voice list` and `harness voice replay`

The `harness` binary reads bundles from a terminal. It finds the data dir like the app (`HARNESS_HOME`, else `~/.harness`, or `~/.harness-dev` for a dev build). It only reads and prints to stdout.

```text
harness voice list                                   Sessions that have recordings
harness voice list <session>                         recordings of a Session
harness voice replay <session> <rec> [--settings recorded|current]
harness voice replay <bundle dir> [--settings recorded|current]
```

`<session>` is a Session id or a Session Directory path. In this repo, run it with `cargo run -q -p harness-tauri --bin harness -- voice list <session>` (a debug build, so it reads `~/.harness-dev` unless `HARNESS_HOME` is set).

`list` shows start time (UTC), length, utterances, words, actions, error decisions, audio state and outcome. No text.

`replay` runs `audio.wav` through the pipeline again and diffs the decisions and `timeline.md` with the recorded ones (`decode_ms` and `host:` errors are ignored). Exit code: 0 same, 1 differs, 2 error.

- `--settings recorded` (default) uses the settings in `recording.json`. It must say `same`. If it differs, the pipeline is not deterministic, or the models differ from the recorded ones: compare `models` with the pins in `crates/harness-voice/src/models.rs`.
- `--settings current` uses the defaults of this build. Use it to check what a fix of the defaults changes for this recording.
- It needs the helper and the models. Helper: `$HARNESS_VOICE_HELPER`, else the one the app downloaded to `<data dir>/runtimes/voice/`. Models: `$HARNESS_VOICE_MODELS`, else `<data dir>/models`. In this repo: `cargo build --release -p harness-voice-helper` and `HARNESS_VOICE_HELPER=$PWD/target/release/harness-voice`.
- It needs `audio.wav`. After retention pruned it (`audio.pruned_at_ms`), only the JSON files and `timeline.md` are left.

To try other settings, copy the bundle to a temp dir, change `settings` in the copy's `recording.json`, and replay the copy by path. Never change the user's bundle.

## App logs

`<data dir>/logs/harness-YYYY-MM-DD.log`: one file per day (UTC date), the newest 7 are kept. The app also writes the same lines to stderr. `RUST_LOG` sets the level (default `info`). Code: `crates/harness-tauri/src/logs.rs`.

The logs hold ids, counts, times, states and errors, never transcript text or audio. Voice lines:

- `voice: downloading the helper and models`, `voice: download 25%` ... `100%`, `voice: download done`, `voice: ready`, or `voice: <error>` when the install failed.
- `voice helper started` (pid, exe, threads), `voice helper loaded the models` (ids, threads, `load_ms`), `voice helper ended by itself` / `voice helper crashed` (with the last stderr lines), `voice helper stopped after 600s idle`.
- `voice recording started` (session, recording, surface, number of hotwords), `voice recording stopped` (duration, stop wait, utterances, words, actions, clock samples), `voice recording sent` (turn, seq), `voice recording ended` / `failed` (reason), `voice pipeline error`, `voice helper error`.

```sh
grep -h 'rec_0193' ~/.harness/logs/harness-*.log
grep -hE 'WARN|ERROR' ~/.harness/logs/harness-$(date -u +%F).log
```

## Common voice issues

**A wrong word.**
1. Find the `final` decision that holds it. Look at its `words`, and at the `partial`s of the same `utt`.
2. Was the right word a hotword or a label? See `hotwords` and `labels` in `recording.json`, and `label_fix` decisions.
3. Is the word cut off at the start? Look at `open` (`onset`, `onset_why`, `preroll_from`) and at `clamped` words.
4. Run `replay --settings recorded` (must be `same`), then `--settings current` to see if this build does better.

**A short phrase after a pause is wrong** (for example "in Linear" as "And then yeah."). Compare its `final` with the `pass` that covers its `utt`: the pass hears it with the speech before it. No `pass`: the recording is older or the piece had one utterance.

**A sentence is cut, or two sentences are merged.**
1. Look at the `close` decisions: `why`, `silence_ms`, `speech_end`, `cut`. `vad` with a short pause means `vad_silence_ms` was too short for this speaker. `max` means the speech was longer than `max_utt_ms`; `cut_window` shows where it looked for a quiet spot.
2. Words missing at the end of an utterance: compare the last word's `e` with `cut` and `postroll_ms`.

**Actions in the wrong place in the timeline.**
1. Compare `t_ms` in `actions.jsonl` with the word times in the `final`s.
2. Look at the `merge` decision of that action: `after` and `rule`.
3. Look at `clock` in `recording.json`. In `samples`, the gap between `context_time` (seconds) and `performance_time` (ms) should stay the same. A jump means the audio clock stalled (for example a Bluetooth switch), and `t_ms` of later actions is off by that much. `method` `perf-fallback` means the window had no audio clock.

**Nothing was heard, or the text is empty.**
1. Is there sound in `audio.wav`? Print the level per second (output to the terminal only):

   ```sh
   python3 - <bundle>/audio.wav <<'EOF'
   import sys, wave, array, math
   w = wave.open(sys.argv[1]); a = array.array('h', w.readframes(w.getnframes()))
   for i in range(0, len(a), 16000):
       s = a[i:i + 16000]; print(i // 16000, 's', round(math.sqrt(sum(x * x for x in s) / len(s)) / 32768, 4))
   EOF
   ```

   All near 0: the mic gave silence (wrong `input.device`, mic permission, or muted).
2. No `vad` decision with `speaking: true`: the VAD never heard speech. Check `p` values and `settings.speech_on`. A VAD id `energy` means Silero did not load.
3. `error` decisions, mainly `host: ` ones (bad audio, the helper exited), and `outcome.error`.
4. The app log of that day: did the helper start and load the models?

**A name is wrong** (for example "Turso" as "Tirso"). Is it in `recording.json` `words` (the user's word list) and `hotwords`? Look for a `word_fix` decision. No fix: the heard word was too far off in spelling or consonants (`sounds_alike` in `timeline.rs`).

**The first words are missing.** Look at the start of `audio.wav`: exact zeros (not low noise) mean the mic gave no signal yet, for example AirPods switching to headset mode (about 2 s). The words said then are not in the audio.

**The wrong language.**
1. Look at the `lang` decisions: `code`, `conf`, `reliable` and `why` per sentence. Short sentences are often not reliable.
2. The live text shows the language of the longest reliable sentence only. The `lang` decisions only label the text; they do not change what the speech model heard.

**Voice input fails or does not start.**
1. `outcome.error` in `recording.json`.
2. The app log: install and download lines, `voice helper started`, `loaded the models`, crashes. Two crashes in a row put voice input in `Failed` until the user turns it on again.
3. `<data dir>/voice.json` holds the Voice setting (`enabled`, `keep_audio_days`, `vad_silence_ms`, `hold_key`).
