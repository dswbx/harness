#!/bin/sh
# Usage: ./run.sh <log name>. Runs the release binary for at most 40s, output to runs/<name>.log.
cd "$(dirname "$0")"
bin=src-tauri/target/release/bundle/macos/TldrawSpike.app/Contents/MacOS/tldraw-tauri-spike
"$bin" > "runs/$1.log" 2>&1 &
pid=$!
( sleep 40; kill "$pid" 2>/dev/null && echo "[run.sh] killed after 40s" >> "runs/$1.log" ) &
wait "$pid"
echo "[run.sh] exit=$?" >> "runs/$1.log"
