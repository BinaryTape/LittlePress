#!/usr/bin/env bash
# Build the optional private program package for the normal Playground example.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
TOOLS_PYTHON="$(uv python find "$(cat "$REPO_ROOT/.python-version")")"
FOUNDATION_TS="$REPO_ROOT/ui-foundation/surface/typescript"
PACKAGE_OUTPUT="$REPO_ROOT/build/packages"
VERSION="$(node -p 'require(process.argv[1]).version' "$REPO_ROOT/ui-foundation/aegis/runtime/package.json")"
PACKAGE_NAME="littlepress-ui-foundation-aegis-$VERSION.tgz"
PACK_WORK="$(mktemp -d)"
trap 'rm -rf "$PACK_WORK"' EXIT

mkdir -p "$PACK_WORK/first" "$PACK_WORK/second" "$PACKAGE_OUTPUT"
corepack pnpm --dir "$FOUNDATION_TS" --filter @littlepress/ui-foundation-contracts build
corepack pnpm --dir "$FOUNDATION_TS" --filter @littlepress/ui-foundation-aegis build
corepack pnpm --dir "$FOUNDATION_TS" --filter @littlepress/ui-foundation-aegis pack --pack-destination "$PACK_WORK/first" >/dev/null
corepack pnpm --dir "$FOUNDATION_TS" --filter @littlepress/ui-foundation-aegis pack --pack-destination "$PACK_WORK/second" >/dev/null
"$TOOLS_PYTHON" "$SCRIPT_DIR/normalize-npm-archive.py" \
  "$PACK_WORK/first/$PACKAGE_NAME" "$PACK_WORK/second/$PACKAGE_NAME"
cmp "$PACK_WORK/first/$PACKAGE_NAME" "$PACK_WORK/second/$PACKAGE_NAME"
cp "$PACK_WORK/first/$PACKAGE_NAME" "$PACKAGE_OUTPUT/$PACKAGE_NAME"
printf '%s\n' "$PACKAGE_OUTPUT/$PACKAGE_NAME"
