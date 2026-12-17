#!/usr/bin/env bash
# Build the optional private program package for the normal Playground example.
# Pass `--if-stale` to reuse an existing tarball and dist/assets outputs when no input has changed.
set -euo pipefail

IF_STALE=0
if [ "${1:-}" = "--if-stale" ]; then
  IF_STALE=1
  shift
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
TOOLS_PYTHON="$(uv python find "$(cat "$REPO_ROOT/.python-version")")"
STAMP_TOOL="$REPO_ROOT/scripts/ci/check-build-stamp.py"
FOUNDATION_TS="$REPO_ROOT/ui-foundation/surface/typescript"
PACKAGE_OUTPUT="$REPO_ROOT/build/packages"
VERSION="$(node -p 'require(process.argv[1]).version' "$REPO_ROOT/ui-foundation/aegis/runtime/package.json")"
NODE_KEY="node=$(node -v)"
PACKAGE_NAME="littlepress-aegis-$VERSION.tgz"
OUTPUT_ARCHIVE="$PACKAGE_OUTPUT/$PACKAGE_NAME"
STAMP_FILE="$PACKAGE_OUTPUT/.littlepress-aegis.stamp"
CONTRACTS_DIST_STAMP="$PACKAGE_OUTPUT/.littlepress-contracts-dist.stamp"

CONTRACTS_INPUTS=(
  --input "$FOUNDATION_TS/package.json"
  --input "$FOUNDATION_TS/pnpm-lock.yaml"
  --input "$FOUNDATION_TS/pnpm-workspace.yaml"
  --input "$FOUNDATION_TS/packages/contracts/package.json"
  --input "$FOUNDATION_TS/packages/contracts/tsconfig.json"
  --input "$FOUNDATION_TS/packages/contracts/src"
  --input "$FOUNDATION_TS/packages/contracts/scripts"
  --input "$REPO_ROOT/ui-foundation/surface/contracts"
  --input "$REPO_ROOT/ui-foundation/surface/LICENSE"
  --input "$REPO_ROOT/ui-foundation/surface/NOTICE"
  --input "$REPO_ROOT/ui-foundation/surface/licenses"
  --input "$REPO_ROOT/ui-foundation/surface/python/src/littlepress_contracts/contracts/a2ui"
  --extra-key "$NODE_KEY"
)

STAMP_ARGS=(
  "${CONTRACTS_INPUTS[@]}"
  --input "$REPO_ROOT/ui-foundation/aegis/runtime/package.json"
  --input "$REPO_ROOT/ui-foundation/aegis/runtime/tsconfig.json"
  --input "$REPO_ROOT/ui-foundation/aegis/runtime/README.md"
  --input "$REPO_ROOT/ui-foundation/aegis/runtime/src"
  --input "$REPO_ROOT/ui-foundation/aegis/runtime/scripts"
  --input "$REPO_ROOT/ui-foundation/aegis/runtime/examples"
  --input "$REPO_ROOT/ui-foundation/aegis/spec"
  --input "$SCRIPT_DIR/normalize-npm-archive.py"
  --input "$SCRIPT_DIR/pack-aegis-runtime.sh"
  --output "$OUTPUT_ARCHIVE"
  --output "$REPO_ROOT/ui-foundation/aegis/runtime/dist"
  --output "$REPO_ROOT/ui-foundation/aegis/runtime/assets"
)

if [ "$IF_STALE" = 1 ] && [ -f "$STAMP_TOOL" ] && "$TOOLS_PYTHON" "$STAMP_TOOL" check --stamp "$STAMP_FILE" "${STAMP_ARGS[@]}"; then
  printf '%s\n' "$OUTPUT_ARCHIVE"
  exit 0
fi

PACK_WORK="$(mktemp -d)"
trap 'rm -rf "$PACK_WORK"' EXIT

mkdir -p "$PACK_WORK/first" "$PACK_WORK/second" "$PACKAGE_OUTPUT"
PACK_DIGEST=""
if [ -f "$STAMP_TOOL" ]; then
  PACK_DIGEST="$("$TOOLS_PYTHON" "$STAMP_TOOL" hash-inputs "${STAMP_ARGS[@]}" || true)"
fi
if ! [ "$IF_STALE" = 1 ] || [ ! -f "$STAMP_TOOL" ] || ! "$TOOLS_PYTHON" "$STAMP_TOOL" check --stamp "$CONTRACTS_DIST_STAMP" \
  "${CONTRACTS_INPUTS[@]}" --output "$FOUNDATION_TS/packages/contracts/dist"; then
  CONTRACTS_DIGEST=""
  if [ -f "$STAMP_TOOL" ]; then
    CONTRACTS_DIGEST="$("$TOOLS_PYTHON" "$STAMP_TOOL" hash-inputs "${CONTRACTS_INPUTS[@]}" || true)"
  fi
  corepack pnpm --dir "$FOUNDATION_TS" --filter @littlepress/contracts build
  if [ -f "$STAMP_TOOL" ] && [ -n "$CONTRACTS_DIGEST" ]; then
    "$TOOLS_PYTHON" "$STAMP_TOOL" write --stamp "$CONTRACTS_DIST_STAMP" \
      --input-digest "$CONTRACTS_DIGEST" "${CONTRACTS_INPUTS[@]}" --output "$FOUNDATION_TS/packages/contracts/dist" || true
  fi
fi
corepack pnpm --dir "$FOUNDATION_TS" --filter @littlepress/aegis build
corepack pnpm --dir "$FOUNDATION_TS" --filter @littlepress/aegis pack --pack-destination "$PACK_WORK/first" >/dev/null
corepack pnpm --dir "$FOUNDATION_TS" --filter @littlepress/aegis pack --pack-destination "$PACK_WORK/second" >/dev/null
"$TOOLS_PYTHON" "$SCRIPT_DIR/normalize-npm-archive.py" \
  "$PACK_WORK/first/$PACKAGE_NAME" "$PACK_WORK/second/$PACKAGE_NAME"
cmp "$PACK_WORK/first/$PACKAGE_NAME" "$PACK_WORK/second/$PACKAGE_NAME"
cp "$PACK_WORK/first/$PACKAGE_NAME" "$OUTPUT_ARCHIVE"
if [ -f "$STAMP_TOOL" ] && [ -n "$PACK_DIGEST" ]; then
  "$TOOLS_PYTHON" "$STAMP_TOOL" write --stamp "$STAMP_FILE" --input-digest "$PACK_DIGEST" "${STAMP_ARGS[@]}" || true
fi
printf '%s\n' "$OUTPUT_ARCHIVE"
