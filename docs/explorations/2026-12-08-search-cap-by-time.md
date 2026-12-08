# Search: keeping the newest 5000 matches by time

2026-12-08. SQLite 3.53 (Python `sqlite3`) and `rusqlite` bundled, on the index the bench `crates/harness-core/tests/search_perf.rs` builds (50 000 made-up messages). Linux, 4 cores shared with other builds (load about 10), so the numbers are noisy and higher than on an M1.

**Observed:**

- The full-text query kept the 5000 matches with the highest rowid. The start-up pass and a rebuild index the newest Sessions first, so after them the newest Sessions have the lowest rowids and were cut for any word with more than 5000 matches.
- Python, 30 queries of words or prefixes that match 22 000 to 49 500 documents, p50 / p95:
  - rowid order (old): 11 / 15 ms.
  - `ORDER BY d.ts_ms DESC, d.id DESC LIMIT 5000` with `bm25()` in the same select: 49 / 57 ms. `bm25()` runs for every match before the sort.
  - Two passes (what the query does now): the newest 5000 ids by `ts_ms` first, then `bm25()` only for them in a second pass over the match (`rowid + 0 IN (...)`): 32 / 48 ms.
  - The same with an index `docs(ts_ms, kind, archived)` walked newest first and the match ids as a set: 21 / 23 ms. Not done: it needs a schema change, and the index would also need `session_id` and `folder` to cover the filters.
- Rare words (under 3000 matches) and phrases: the same in every variant (under 5 ms at p95 for rare words, about 20 ms for phrases).
- The bench, 300 mixed queries: rowid order p95 21 to 26 ms, p99 27 to 32 ms; two passes p95 44 to 49 ms, p99 57 to 63 ms.

**Assumed / unverified:**

- On an M1 the cost should scale like the rowid baseline did (the plan has p95 12.7 ms there), which would put the two passes near p95 25 ms.

**Open questions:**

- Measure the bench on an M1. If p95 goes over 30 ms, the covering `ts_ms` index above is the next step (with a schema version bump).
