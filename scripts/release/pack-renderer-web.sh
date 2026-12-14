#!/usr/bin/env bash
# Build the private Web renderer and place one deterministic tarball at the repository package path.
# Pass `--if-stale` to reuse an existing tarball and dist outputs when no input has changed.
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
VERSION="$(node -p 'require(process.argv[1]).version' "$FOUNDATION_TS/packages/renderer-web/package.json")"
PACKAGE_NAME="littlepress-web-$VERSION.tgz"
OUTPUT_ARCHIVE="$PACKAGE_OUTPUT/$PACKAGE_NAME"
STAMP_FILE="$PACKAGE_OUTPUT/.littlepress-web.stamp"
CONTRACTS_STAMP="$PACKAGE_OUTPUT/.littlepress-contracts-dist.stamp"

STAMP_ARGS=(
  --input "$FOUNDATION_TS/package.json"
  --input "$FOUNDATION_TS/pnpm-lock.yaml"
  --input "$FOUNDATION_TS/pnpm-workspace.yaml"
  --input "$FOUNDATION_TS/packages/contracts/package.json"
  --input "$FOUNDATION_TS/packages/contracts/tsconfig.json"
  --input "$FOUNDATION_TS/packages/contracts/src"
  --input "$FOUNDATION_TS/packages/contracts/scripts"
  --input "$FOUNDATION_TS/packages/renderer-web/package.json"
  --input "$FOUNDATION_TS/packages/renderer-web/tsconfig.json"
  --input "$FOUNDATION_TS/packages/renderer-web/tsconfig.build.json"
  --input "$FOUNDATION_TS/packages/renderer-web/README.md"
  --input "$FOUNDATION_TS/packages/renderer-web/LICENSE"
  --input "$FOUNDATION_TS/packages/renderer-web/NOTICE"
  --input "$FOUNDATION_TS/packages/renderer-web/licenses/LUCIDE-LICENSE.txt"
  --input "$FOUNDATION_TS/packages/renderer-web/src"
  --input "$FOUNDATION_TS/packages/renderer-web/scripts"
  --input "$REPO_ROOT/ui-foundation/surface/contracts"
  --input "$REPO_ROOT/ui-foundation/surface/LICENSE"
  --input "$REPO_ROOT/ui-foundation/surface/NOTICE"
  --input "$REPO_ROOT/ui-foundation/surface/licenses"
  --input "$REPO_ROOT/ui-foundation/surface/python/src/littlepress_contracts/contracts/a2ui"
  --input "$SCRIPT_DIR/normalize-npm-archive.py"
  --input "$SCRIPT_DIR/pack-renderer-web.sh"
  --output "$OUTPUT_ARCHIVE"
  --output "$FOUNDATION_TS/packages/renderer-web/dist"
  --output "$FOUNDATION_TS/packages/contracts/dist"
)

if [ "$IF_STALE" = 1 ] && [ -f "$STAMP_TOOL" ] && "$TOOLS_PYTHON" "$STAMP_TOOL" check --stamp "$STAMP_FILE" "${STAMP_ARGS[@]}"; then
  printf '%s\n' "$OUTPUT_ARCHIVE"
  exit 0
fi

PACK_WORK="$(mktemp -d)"
trap 'rm -rf "$PACK_WORK"' EXIT

mkdir -p "$PACK_WORK/first" "$PACK_WORK/second" "$PACKAGE_OUTPUT"
INSTALL_STAMP="$FOUNDATION_TS/node_modules/.littlepress-install.stamp"
if [ ! -f "$STAMP_TOOL" ] || ! "$TOOLS_PYTHON" "$STAMP_TOOL" check --stamp "$INSTALL_STAMP" \
  --input "$FOUNDATION_TS/package.json" \
  --input "$FOUNDATION_TS/pnpm-lock.yaml" \
  --input "$FOUNDATION_TS/pnpm-workspace.yaml" \
  --output "$FOUNDATION_TS/node_modules/.modules.yaml"; then
  CI=true corepack pnpm --dir "$FOUNDATION_TS" install --frozen-lockfile
  if [ -f "$STAMP_TOOL" ]; then
    "$TOOLS_PYTHON" "$STAMP_TOOL" write --stamp "$INSTALL_STAMP" \
      --input "$FOUNDATION_TS/package.json" \
      --input "$FOUNDATION_TS/pnpm-lock.yaml" \
      --input "$FOUNDATION_TS/pnpm-workspace.yaml" \
      --output "$FOUNDATION_TS/node_modules/.modules.yaml" || true
  fi
fi
corepack pnpm --dir "$FOUNDATION_TS" --filter @littlepress/web... build
if [ -f "$STAMP_TOOL" ]; then
  "$TOOLS_PYTHON" "$STAMP_TOOL" write --stamp "$CONTRACTS_STAMP" \
    --input "$FOUNDATION_TS/package.json" \
    --input "$FOUNDATION_TS/pnpm-lock.yaml" \
    --input "$FOUNDATION_TS/pnpm-workspace.yaml" \
    --input "$FOUNDATION_TS/packages/contracts/package.json" \
    --input "$FOUNDATION_TS/packages/contracts/tsconfig.json" \
    --input "$FOUNDATION_TS/packages/contracts/src" \
    --input "$FOUNDATION_TS/packages/contracts/scripts" \
    --input "$REPO_ROOT/ui-foundation/surface/contracts" \
    --input "$REPO_ROOT/ui-foundation/surface/LICENSE" \
    --input "$REPO_ROOT/ui-foundation/surface/NOTICE" \
    --input "$REPO_ROOT/ui-foundation/surface/licenses" \
    --input "$REPO_ROOT/ui-foundation/surface/python/src/littlepress_contracts/contracts/a2ui" \
    --output "$FOUNDATION_TS/packages/contracts/dist" || true
fi

corepack pnpm --dir "$FOUNDATION_TS" --filter @littlepress/web pack --pack-destination "$PACK_WORK/first" >/dev/null
if [ "$IF_STALE" = 1 ]; then
  "$TOOLS_PYTHON" "$SCRIPT_DIR/normalize-npm-archive.py" "$PACK_WORK/first/$PACKAGE_NAME"
else
  corepack pnpm --dir "$FOUNDATION_TS" --filter @littlepress/web pack --pack-destination "$PACK_WORK/second" >/dev/null
  "$TOOLS_PYTHON" "$SCRIPT_DIR/normalize-npm-archive.py" \
    "$PACK_WORK/first/$PACKAGE_NAME" \
    "$PACK_WORK/second/$PACKAGE_NAME"
  cmp "$PACK_WORK/first/$PACKAGE_NAME" "$PACK_WORK/second/$PACKAGE_NAME"
fi
cp "$PACK_WORK/first/$PACKAGE_NAME" "$OUTPUT_ARCHIVE"
if [ -f "$STAMP_TOOL" ]; then
  "$TOOLS_PYTHON" "$STAMP_TOOL" write --stamp "$STAMP_FILE" "${STAMP_ARGS[@]}" || true
fi
printf '%s\n' "$OUTPUT_ARCHIVE"
