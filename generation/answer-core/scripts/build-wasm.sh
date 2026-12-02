#!/usr/bin/env bash
set -euo pipefail

CORE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ANSWER_ROOT="$(cd "$CORE_ROOT/../answer" && pwd)"
OUT_DIR="${1:-$ANSWER_ROOT/wasm}"

if command -v rustup >/dev/null 2>&1; then
  TOOLCHAIN_BIN="$(dirname "$(rustup which cargo)")"
  export PATH="$TOOLCHAIN_BIN:$PATH"
fi

cd "$CORE_ROOT"
cargo build --target wasm32-unknown-unknown --release -p littlepress-answer-wasm

mkdir -p "$OUT_DIR"
wasm-bindgen \
  --target web \
  --out-dir "$OUT_DIR" \
  "$CORE_ROOT/target/wasm32-unknown-unknown/release/littlepress_answer_wasm.wasm"

# Remove unused wasm-bindgen package.json / .gitignore so pnpm & tsc stay clean.
rm -f "$OUT_DIR/.gitignore" "$OUT_DIR/package.json"
printf '[answer-core] Built WASM package into %s\n' "$OUT_DIR"
