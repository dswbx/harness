#!/bin/sh
# Builds the v3 fixtures, loads them in v5, then loads the v5 snapshot back in v3.
# Logs go to out/ (git-ignored).
set -e
cd "$(dirname "$0")"
mkdir -p out
(cd v3 && bun install && NO_COLOR=1 bunx vitest run make-fixture.test.ts) > out/1-v3-make-fixture.log 2>&1
(cd v5 && bun install && NO_COLOR=1 bunx vitest run) > out/2-v5-load-v3.log 2>&1
(cd v3 && NO_COLOR=1 bunx vitest run load-v5.test.ts) > out/3-v3-load-v5.log 2>&1
grep -h -E "Tests " out/*.log
