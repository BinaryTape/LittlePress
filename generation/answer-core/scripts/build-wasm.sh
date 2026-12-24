#!/usr/bin/env bash
set -euo pipefail

CORE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$CORE_ROOT/../.." && pwd)"
ANSWER_ROOT="$(cd "$CORE_ROOT/../answer" && pwd)"

# `--if-stale`: skip the build when the output exists and its content-hashed stamp matches all Rust
# inputs, lockfile, toolchain pin, and compiler/wasm-bindgen versions.
IF_STALE=0
if [ "${1:-}" = "--if-stale" ]; then
  IF_STALE=1
  shift
fi
OUT_DIR="${1:-$ANSWER_ROOT/wasm}"
OUT_WASM="$OUT_DIR/littlepress_answer_wasm_bg.wasm"
OUT_JS="$OUT_DIR/littlepress_answer_wasm.js"
STAMP_FILE="$OUT_DIR/.littlepress-wasm.stamp"
STAMP_TOOL="$REPO_ROOT/scripts/ci/check-build-stamp.py"
TOOLS_PYTHON="$(uv python find "$(cat "$REPO_ROOT/.python-version")" 2>/dev/null || command -v python3)"

if command -v rustup >/dev/null 2>&1; then
  TOOLCHAIN_BIN="$(dirname "$(cd "$CORE_ROOT" && rustup which cargo)")"
  export PATH="$TOOLCHAIN_BIN:$PATH"
fi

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

RUSTC_VERSION="$(cd "$CORE_ROOT" && rustc --version)"
STAMP_ARGS=(
  --input "$CORE_ROOT/crates"
  --input "$CORE_ROOT/Cargo.toml"
  --input "$CORE_ROOT/Cargo.lock"
  --input "$CORE_ROOT/rust-toolchain.toml"
  --input "$CORE_ROOT/LICENSE.markdown-it"
  --input "$CORE_ROOT/scripts/build-wasm.sh"
  --extra-key "$RUSTC_VERSION|wasm-bindgen $WB_VERSION"
  --output "$OUT_WASM"
  --output "$OUT_JS"
  --output "$OUT_DIR/littlepress_answer_wasm.d.ts"
  --output "$OUT_DIR/littlepress_answer_wasm_bg.wasm.d.ts"
  --output "$OUT_DIR/LICENSE.markdown-it"
)

if [ "$IF_STALE" = 1 ] && [ -f "$STAMP_TOOL" ] && "$TOOLS_PYTHON" "$STAMP_TOOL" check --stamp "$STAMP_FILE" "${STAMP_ARGS[@]}"; then
  printf '[answer-core] WASM package in %s is up to date\n' "$OUT_DIR"
  exit 0
fi

WASM_DIGEST=""
if [ -f "$STAMP_TOOL" ]; then
  WASM_DIGEST="$("$TOOLS_PYTHON" "$STAMP_TOOL" hash-inputs "${STAMP_ARGS[@]}" || true)"
fi

cd "$CORE_ROOT"
cargo build --target wasm32-unknown-unknown --profile wasm -p littlepress-answer-wasm

mkdir -p "$OUT_DIR"
# The debug names only label stack frames, which `coreCrash` (generation/answer/src/_core.ts) drops:
# it reports the panic message, and that comes from the data section.
wasm-bindgen \
  --target web \
  --remove-name-section \
  --out-dir "$OUT_DIR" \
  "${CARGO_TARGET_DIR:-$CORE_ROOT/target}/wasm32-unknown-unknown/wasm/littlepress_answer_wasm.wasm"

# Remove unused wasm-bindgen package.json / .gitignore so pnpm & tsc stay clean.
cp "$CORE_ROOT/LICENSE.markdown-it" "$OUT_DIR/LICENSE.markdown-it"
rm -f "$OUT_DIR/.gitignore" "$OUT_DIR/package.json"
if [ -f "$STAMP_TOOL" ] && [ -n "$WASM_DIGEST" ]; then
  "$TOOLS_PYTHON" "$STAMP_TOOL" write --stamp "$STAMP_FILE" --input-digest "$WASM_DIGEST" "${STAMP_ARGS[@]}" || true
fi
printf '[answer-core] Built WASM package into %s\n' "$OUT_DIR"
