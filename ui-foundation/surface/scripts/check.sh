#!/usr/bin/env sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
PYTHON_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/../python" && pwd)
TYPESCRIPT_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/../typescript" && pwd)
DIST_DIR=$(mktemp -d)
trap 'rm -rf "$DIST_DIR"' EXIT

cd "$PYTHON_DIR"
uv sync --frozen
uv run python ../scripts/export-catalog.py --check
uv run python ../scripts/export-contracts.py --check
uv run python ../scripts/sync-mobile-test-fixtures.py --check
uv run pytest
uv run mypy src tests
uv run ruff check src tests
uv build --out-dir "$DIST_DIR"

WHEEL_PATH=$(find "$DIST_DIR" -maxdepth 1 -name '*.whl' -print -quit)
test -n "$WHEEL_PATH"
uv run --isolated --no-project python -c \
  'import sys, zipfile; names = zipfile.ZipFile(sys.argv[1]).namelist(); required = {"littlepress_foundation/catalog/base-catalog.json", "littlepress_foundation/catalog/calculation-functions.json", "littlepress_foundation/catalog/littlepress-atlas-catalog.json", "littlepress_foundation/catalog/icon-runtime-manifest.json", "littlepress_foundation/catalog/style-tokens.json"}; assert required.issubset(names), sorted(required - set(names))' \
  "$WHEEL_PATH"
uv run --isolated --no-project --with "$WHEEL_PATH" python -c \
  'from littlepress_foundation.contracts import contract_schema; from littlepress_foundation.contracts.a2ui import a2ui_schema_integrity_errors; assert a2ui_schema_integrity_errors() == []; assert contract_schema("GenerateRequest")["$ref"].endswith("/GenerateRequest")'
uv run --isolated --no-project --python 3.11 --with "$WHEEL_PATH" python -c \
  'from littlepress_foundation.contracts import contract_schema; assert contract_schema("SurfaceArtifact")["$ref"].endswith("/SurfaceArtifact")'

cd "$TYPESCRIPT_DIR"
CI=true corepack pnpm install --frozen-lockfile
node ../scripts/catalog-icons.mjs --check
node ../scripts/catalog-styles.mjs --check
node ../scripts/catalog-themes.mjs --check
corepack pnpm test
# Both package test commands build their outputs; the renderer also checks both
# React type versions. Only the contracts package needs a separate type check.
corepack pnpm --filter @littlepress/ui-foundation-contracts typecheck
