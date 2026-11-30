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
# The DSH plugin's npm package is its self-contained build output (the LP-MDX compiler bundled in).
DSH_PLUGIN_BUILD="$(mktemp -d)"
trap 'rm -rf "$DSH_PLUGIN_BUILD"' EXIT
"$ROOT/integrations/scripts/build-dsh-plugin.sh" --out-dir "$DSH_PLUGIN_BUILD/package"
DSH_PLUGIN_ARCHIVE="$(cd "$DSH_PLUGIN_BUILD/package" && npm pack --silent --pack-destination "$OUT/npm" | tail -n 1)"
"$TOOLS_PYTHON" "$ROOT/scripts/release/normalize-npm-archive.py" "$OUT/npm/$DSH_PLUGIN_ARCHIVE"

PACKAGE_NAMES="$ROOT/scripts/release/package-names.json"
CONTRACTS_PROJECT="$(jq -er '.pypi.contracts.name' "$PACKAGE_NAMES")"
INTEGRATIONS_PROJECT="$(jq -er '.pypi.integrations.name' "$PACKAGE_NAMES")"
uv build --no-create-gitignore --directory "$ROOT/ui-foundation/surface/python" --out-dir "$OUT/pypi/$CONTRACTS_PROJECT"
uv build --no-create-gitignore --directory "$ROOT/integrations/python" --out-dir "$OUT/pypi/$INTEGRATIONS_PROJECT"

"$TOOLS_PYTHON" "$ROOT/scripts/release/package-registry.py" bundle-maven \
  "$ROOT/ui-foundation/android/build/preview-maven" "$VERSION" --output "$OUT/maven.zip"

swift package --package-path "$ROOT" dump-package |
  jq -e '{name, products: [.products[] | {name}]}' > "$OUT/SWIFTPM.json"
"$TOOLS_PYTHON" "$ROOT/scripts/release/package-registry.py" verify-names "$OUT" "$VERSION"

git -C "$ROOT" rev-parse HEAD > "$OUT/REVISION"
(
  cd "$OUT"
  shasum -a 256 REVISION SWIFTPM.json maven.zip npm/*.tgz pypi/*/* > SHA256SUMS
)
