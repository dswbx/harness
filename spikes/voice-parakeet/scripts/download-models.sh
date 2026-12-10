#!/usr/bin/env bash
# Download model files into ../models (idempotent, resumable).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
M="$ROOT/models"
mkdir -p "$M/tdt-v3-int8" "$M/eou-120m"

TDT=https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx/resolve/main
EOU=https://huggingface.co/altunenes/parakeet-rs/resolve/main/realtime_eou_120m-v1-onnx
VAD=https://github.com/snakers4/silero-vad/raw/master/src/silero_vad/data/silero_vad.onnx

fetch() { # url dest
  local url="$1" dest="$2"
  if [[ -s "$dest" ]]; then echo "ok   $dest"; return; fi
  echo "get  $dest"
  curl -fL -C - --progress-bar -o "$dest.part" "$url"
  mv "$dest.part" "$dest"
}

fetch "$TDT/encoder-model.int8.onnx"       "$M/tdt-v3-int8/encoder-model.int8.onnx"
fetch "$TDT/decoder_joint-model.int8.onnx" "$M/tdt-v3-int8/decoder_joint-model.int8.onnx"
fetch "$TDT/vocab.txt"                     "$M/tdt-v3-int8/vocab.txt"
fetch "$TDT/config.json"                   "$M/tdt-v3-int8/config.json"
fetch "$EOU/encoder.onnx"                  "$M/eou-120m/encoder.onnx"
fetch "$EOU/decoder_joint.onnx"            "$M/eou-120m/decoder_joint.onnx"
fetch "$EOU/tokenizer.json"                "$M/eou-120m/tokenizer.json"
fetch "$VAD"                               "$M/silero_vad.onnx"
du -sh "$M"
