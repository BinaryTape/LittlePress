#!/usr/bin/env bash
set -euo pipefail

CORE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ANSWER_ROOT="$(cd "$CORE_ROOT/../answer" && pwd)"
OUT_DIR="${1:-$ANSWER_ROOT/wasm}"

if command -v rustup >/dev/null 2>&1; then
  TOOLCHAIN_BIN="$(dirname "$(cd "$CORE_ROOT" && rustup which cargo)")"
  export PATH="$TOOLCHAIN_BIN:$PATH"
fi

cd "$CORE_ROOT"

# The wasm-bindgen CLI must match the wasm-bindgen crate version locked in Cargo.lock.
WB_VERSION="$(awk '/^name = "wasm-bindgen"$/{getline; gsub(/[^0-9.]/,"",$0); print; exit}' "$CORE_ROOT/Cargo.lock")"
if [ -z "$WB_VERSION" ]; then
  printf '[answer-core] Could not find wasm-bindgen in %s/Cargo.lock\n' "$CORE_ROOT" >&2
  exit 1
fi
if ! command -v wasm-bindgen >/dev/null 2>&1 || [ "$(wasm-bindgen --version)" != "wasm-bindgen $WB_VERSION" ]; then
  printf '[answer-core] wasm-bindgen CLI %s is required (Cargo.lock), found: %s\n' "$WB_VERSION" "$(wasm-bindgen --version 2>/dev/null || echo none)" >&2
  printf '[answer-core] Install with: cargo install --locked wasm-bindgen-cli --version %s\n' "$WB_VERSION" >&2
  exit 1
fi

cargo build --target wasm32-unknown-unknown --release -p littlepress-answer-wasm

mkdir -p "$OUT_DIR"
wasm-bindgen \
  --target web \
  --out-dir "$OUT_DIR" \
  "$CORE_ROOT/target/wasm32-unknown-unknown/release/littlepress_answer_wasm.wasm"

# Remove unused wasm-bindgen package.json / .gitignore so pnpm & tsc stay clean.
cp "$CORE_ROOT/crates/py/LICENSE.markdown-it" "$OUT_DIR/LICENSE.markdown-it"
rm -f "$OUT_DIR/.gitignore" "$OUT_DIR/package.json"
printf '[answer-core] Built WASM package into %s\n' "$OUT_DIR"
