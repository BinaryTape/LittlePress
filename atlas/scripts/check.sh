#!/usr/bin/env bash
set -euo pipefail

MODULE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="$(mktemp -d)"
trap 'rm -rf "$DIST_DIR"' EXIT

CI=true corepack pnpm --dir "$MODULE_ROOT/catalog/lab" install --frozen-lockfile
"$MODULE_ROOT/scripts/export-catalog.sh" --verify
corepack pnpm --dir "$MODULE_ROOT/catalog/lab" typecheck
node --test "$MODULE_ROOT"/catalog/test/*.test.mjs

uv sync --directory "$MODULE_ROOT/retrieval" --frozen
uv run --directory "$MODULE_ROOT/retrieval" ruff format --check src tests scripts
uv run --directory "$MODULE_ROOT/retrieval" ruff check src tests scripts
uv run --directory "$MODULE_ROOT/retrieval" mypy src tests
uv run --directory "$MODULE_ROOT/retrieval" pytest
uv build --directory "$MODULE_ROOT/retrieval" --out-dir "$DIST_DIR"
