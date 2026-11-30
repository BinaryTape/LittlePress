#!/usr/bin/env bash
# Build the DeepSeek Harness plugin and pack its self-contained output as the npm tarball.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
TOOLS_PYTHON="$(uv python find "$(cat "$REPO_ROOT/.python-version")")"
DESTINATION="${1:?Expected the directory for the npm tarball}"
DESTINATION="$(cd "$DESTINATION" && pwd)"
BUILD="$(mktemp -d)"
trap 'rm -rf "$BUILD"' EXIT

# The build output is the npm package: the LP-MDX compiler and every LittlePress module are bundled
# and its manifest declares no dependencies (see integrations/typescript/plugins/dsh/scripts/build.mjs).
"$REPO_ROOT/integrations/scripts/build-dsh-plugin.sh" --out-dir "$BUILD/package" >&2
ARCHIVE="$(cd "$BUILD/package" && npm pack --silent --pack-destination "$DESTINATION" | tail -n 1)"
"$TOOLS_PYTHON" "$SCRIPT_DIR/normalize-npm-archive.py" "$DESTINATION/$ARCHIVE"
printf '%s\n' "$DESTINATION/$ARCHIVE"
