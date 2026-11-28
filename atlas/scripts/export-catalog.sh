#!/usr/bin/env bash
# Thin wrapper for the Atlas export pipeline.
#
# Foundation exports public component definitions, icons, styles and the wire catalog first.
# Atlas then exports only generation knowledge and icon-search metadata keyed by component id.
#
#   ./atlas/scripts/export-catalog.sh            Export and verify.
#   ./atlas/scripts/export-catalog.sh --verify   Verify without exporting again.
#
# Output: atlas/catalog/generated/catalog-extension.json.
#       atlas/catalog/generated/icon-authoring-index.json
#       atlas/catalog/generated/icon-semantic-index.json
#       atlas/catalog/generated/icon-semantic-vectors.npy

set -euo pipefail

ATLAS_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOOLS_DIR="${ATLAS_ROOT}/catalog/tools"
REPO_ROOT="$(cd "${ATLAS_ROOT}/.." && pwd)"
FOUNDATION_ROOT="${REPO_ROOT}/ui-foundation/surface"

if ! command -v node >/dev/null 2>&1; then
  echo "error: node not found on PATH" >&2
  exit 1
fi

if [ "${1:-}" = "--verify" ]; then
  node "${FOUNDATION_ROOT}/scripts/catalog-icons.mjs" --check
  node "${FOUNDATION_ROOT}/scripts/catalog-styles.mjs" --check
  uv run --directory "${FOUNDATION_ROOT}/python" python ../scripts/export-catalog.py --check
else
  node "${FOUNDATION_ROOT}/scripts/catalog-icons.mjs"
  node "${FOUNDATION_ROOT}/scripts/catalog-styles.mjs"
  uv run --directory "${FOUNDATION_ROOT}/python" python ../scripts/export-catalog.py
fi

uv run --directory "${ATLAS_ROOT}/retrieval" python "${ATLAS_ROOT}/scripts/validate-business-sources.py" --require-docs
if [ "${1:-}" = "--verify" ]; then
  node "${TOOLS_DIR}/export-catalog.mjs" --check
else
  node "${TOOLS_DIR}/export-catalog.mjs"
fi

node "${TOOLS_DIR}/verify-catalog-gen.mjs"
(
  cd "${ATLAS_ROOT}/retrieval"
  uv run python scripts/generate_icon_semantic_index.py --check
)

if [ "${1:-}" = "--verify" ]; then
  uv run --directory "${ATLAS_ROOT}/retrieval" python scripts/sync_resources.py --check
else
  uv run --directory "${ATLAS_ROOT}/retrieval" python scripts/sync_resources.py
fi
