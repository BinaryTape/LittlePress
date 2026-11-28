#!/usr/bin/env bash
# Prepare the exact archive files that a subsequent release can upload.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT="${1:?Expected a new output directory}"
mkdir "$OUT"
OUT="$(cd "$OUT" && pwd)"
VERSION="$(cat "$ROOT/VERSION")"
TOOLS_PYTHON="$(uv python find "$(cat "$ROOT/.python-version")")"

"$ROOT/scripts/release/build-client-artifacts.sh" "$OUT/client"
mkdir "$OUT/npm" "$OUT/pypi"
cp "$OUT/client/files/"*.tgz "$OUT/npm/"
CI=true corepack pnpm --dir "$ROOT/ui-foundation/surface/typescript" install --frozen-lockfile
AEGIS_ARCHIVE="$("$ROOT/scripts/release/pack-aegis-runtime.sh" | tail -n 1)"
cp "$AEGIS_ARCHIVE" "$OUT/npm/"

uv build --directory "$ROOT/ui-foundation/surface/python" --out-dir "$OUT/pypi/littlepress-ui-foundation"
uv build --directory "$ROOT/integrations/python" --out-dir "$OUT/pypi/littlepress-harness-integrations"

"$TOOLS_PYTHON" "$ROOT/scripts/release/package-registry.py" bundle-maven \
  "$ROOT/ui-foundation/android/build/preview-maven" "$VERSION" --output "$OUT/maven.zip"

git -C "$ROOT" rev-parse HEAD > "$OUT/REVISION"
(
  cd "$OUT"
  shasum -a 256 REVISION maven.zip npm/*.tgz pypi/*/* > SHA256SUMS
)
