#!/usr/bin/env sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)

fail() {
  printf '[doctor] Failed: %s\n' "$1" >&2
  exit 1
}

version_triplet() {
  printf '%s\n' "$1" | sed -E 's/[^0-9]*([0-9]+)\.([0-9]+)\.([0-9]+).*/\1 \2 \3/'
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || fail "$1 is required but was not found."
}

require_command node
require_command corepack
require_command uv
require_command rustup
require_command cargo

node_version=$(node -v)
node_major=$(printf '%s\n' "$node_version" | sed -E 's/^v?([0-9]+).*/\1/')
[ "$node_major" = "24" ] || fail "Node.js must satisfy >=24 <25, got $node_version"

# Every module pins the same pnpm in `packageManager`; read it from one of them.
pnpm_pin=$(node -p 'require(process.argv[1]).packageManager' "$REPO_ROOT/ui-foundation/surface/typescript/package.json")
expected_pnpm=${pnpm_pin#pnpm@}
pnpm_version=$(cd "$REPO_ROOT/ui-foundation/surface/typescript" && corepack pnpm -v)
[ "$pnpm_version" = "$expected_pnpm" ] || fail "pnpm must be $expected_pnpm, got $pnpm_version"
# Scripts run `corepack pnpm --dir <module>` from the repository root, which has no
# package.json, so Corepack starts its global default pnpm there, and that pnpm refuses a
# module pinned to another version (ERR_PNPM_BAD_PM_VERSION). CI activates the pin first.
root_pnpm=$(cd "$REPO_ROOT" && corepack pnpm -v 2>/dev/null) || root_pnpm="unknown"
[ "$root_pnpm" = "$expected_pnpm" ] || \
  fail "Corepack's default pnpm is $root_pnpm, but scripts that run from the repository root need $expected_pnpm. Run: corepack install -g pnpm@$expected_pnpm"

expected_python_minor=$(cat "$REPO_ROOT/.python-version")
python_bin=$(uv python find "$expected_python_minor" 2>/dev/null) || \
  fail "Python $expected_python_minor.x must be available through uv."
python_version=$("$python_bin" --version)
python_minor=$(printf '%s\n' "$python_version" | sed -E 's/[^0-9]*([0-9]+\.[0-9]+).*/\1/')
[ "$python_minor" = "$expected_python_minor" ] || fail "Python must be $expected_python_minor.x, got $python_version"

uv_version=$(uv --version)
set -- $(version_triplet "$uv_version")
uv_major=$1
uv_minor=$2
uv_patch=$3
if [ "$uv_major" -lt 0 ] || { [ "$uv_major" -eq 0 ] && [ "$uv_minor" -lt 10 ]; } || { [ "$uv_major" -eq 0 ] && [ "$uv_minor" -eq 10 ] && [ "$uv_patch" -lt 10 ]; }; then
  fail "uv must be at least 0.10.10, got $uv_version"
fi

(cd "$REPO_ROOT/generation/answer-core" && rustup target list --installed 2>/dev/null) | grep -qx 'wasm32-unknown-unknown' || \
  fail "Rust target wasm32-unknown-unknown is missing from the pinned toolchain; run: (cd generation/answer-core && rustup target add wasm32-unknown-unknown)"
require_command wasm-bindgen
wb_expected=$(awk '/^name = "wasm-bindgen"$/{getline; gsub(/[^0-9.]/,"",$0); print; exit}' "$REPO_ROOT/generation/answer-core/Cargo.lock")
wb_version=$(wasm-bindgen --version)
[ "$wb_version" = "wasm-bindgen $wb_expected" ] || \
  fail "wasm-bindgen must be $wb_expected (generation/answer-core/Cargo.lock), got $wb_version; run: cargo install --locked wasm-bindgen-cli --version $wb_expected"
rust_version=$(cd "$REPO_ROOT/generation/answer-core" && cargo --version)

printf '[doctor] Environment looks compatible.\n'
printf -- '- node:   %s\n' "$node_version"
printf -- '- pnpm:   %s\n' "$pnpm_version"
printf -- '- uv:     %s\n' "$uv_version"
printf -- '- python: %s\n' "$python_version"
printf -- '- rust:   %s\n' "$rust_version"
printf -- '- wasm-bindgen: %s\n' "$wb_version"
