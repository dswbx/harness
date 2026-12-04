# Embedding runtime for semantic search

2026-12-03. candle (bert), tokenizers, `bge-small-en-v1.5` at commit 5c38ec7, macOS 26 on Apple silicon (aarch64). Release build of `crates/harness-embed`.

**Observed:**

- Helper binary: 6.49 MB (aarch64, release). A clean release compile takes about 39 s.
- Start: ready after about 50 ms with warm files, 0.45 to 0.7 s cold.
- Speed: a batch of 16 chunks of about 400 tokens takes 1.31 s with 2 threads and 0.95 s with 4. A short query takes 4 to 6 ms.
- Thread limit: the thread count is set by env vars (`RAYON_NUM_THREADS`, `CANDLE_NUM_THREADS`, `VECLIB_MAXIMUM_THREADS`) next to the `--threads` flag. CPU time divided by real time: 1.0 with 1 thread, 1.7 with 2, 2.5 with 4. So the limit holds.
- Similarity (cosine, 9 short queries, 12 made-up docs):

| Pairs     | Min  | Median | p90  | p95  | Max  |
| --------- | ---- | ------ | ---- | ---- | ---- |
| Related   | 0.63 | 0.70   |      |      | 0.79 |
| Unrelated |      | 0.47   | 0.57 | 0.58 | 0.65 |

The unrelated maximum is a two-word filler message. A limit of 0.6 keeps all related pairs and drops about 97% of the unrelated ones.

**Runtime comparison:**

- `ort` / `fastembed` (ONNX Runtime): no prebuilt library for x86_64 macOS in `ort`'s download table. A universal build would need our own ONNX Runtime build.
- `candle`: plain Rust, one build for each architecture, small binary. Slower than ONNX Runtime in general, but fast enough here (see the numbers above).
- In the app binary or as a helper: we chose a helper (a pinned download, like Agents). The user decided that ML code and the model stay out of the app.

**Assumed / unverified:** the x86_64 build was not tried. Only the release workflow builds it. Speed on Intel Macs is unknown. The similarity numbers come from a small set of made-up English texts, so the limit of 0.6 may need a change with real data. Other languages were not measured (the model is English only).

**Open questions:** does the x86_64 helper build and run in CI? Is 2 threads still right on a slow Intel Mac? Would ONNX Runtime inside the helper only (not in the app) be much faster on aarch64?
