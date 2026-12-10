#!/usr/bin/env bash
# Generate 16 kHz mono 16-bit test WAVs into ../samples with macOS `say`.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
S="$ROOT/samples"
BIN="$ROOT/server/target/release/voice-parakeet-server"
mkdir -p "$S"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

say_to() { # voice out text
  say -v "$1" -o "$2" --file-format=WAVE --data-format=LEI16@16000 "$3"
}

# First installed voice for a locale, e.g. fr_FR.
voice_for() { say -v '?' | awk -v loc="$1" '$0 ~ loc {sub(/ +[a-z][a-z]_[A-Z][A-Z].*/, ""); print; exit}'; }

EN=Samantha; say -v '?' | grep -q '^Samantha ' || EN="$(voice_for en_US)"
DE=Anna;     say -v '?' | grep -q '^Anna ' || DE="$(voice_for de_DE)"
FR=Thomas;   say -v '?' | grep -q '^Thomas ' || FR="$(voice_for fr_FR)"
echo "voices: en=$EN de=$DE fr=$FR"

say_to "$EN" "$S/en-commands.wav" "Make this bigger. [[slnc 1200]] Move the login box next to API notes. [[slnc 1500]] Open the changes panel."
say_to "$EN" "$S/en-jargon.wav" "Open the pin composer and start a side chat. [[slnc 800]] Collapse the subcanvas. [[slnc 800]] Connect the Signup flow to the Database."
say_to "$DE" "$S/de.wav" "Mach dieses Feld größer und schiebe es neben die Notizen. [[slnc 800]] Öffne danach bitte das Änderungsfenster."
say_to "$FR" "$S/fr.wav" "Agrandis cette boîte et place-la à côté des notes. [[slnc 800]] Ensuite, ouvre le panneau des modifications."
say_to "$EN" "$S/short.wav" "this one"

# mixed: English, German, English (concatenated with 800 ms gaps)
say_to "$EN" "$TMP/m1.wav" "Move this box to the right."
say_to "$DE" "$TMP/m2.wav" "Und mach die Schrift bitte etwas größer."
say_to "$EN" "$TMP/m3.wav" "Then delete the old note."
if [[ ! -x "$BIN" ]]; then (cd "$ROOT/server" && cargo build --release); fi
"$BIN" concat "$S/mixed.wav" "$TMP/m1.wav" "$TMP/m2.wav" "$TMP/m3.wav" --gap-ms 800

ls -la "$S"
