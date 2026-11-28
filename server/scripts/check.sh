#!/usr/bin/env bash
# Cloud API checks: tests, lint, types and the committed partner contract.
set -euo pipefail

MODULE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

cd "$MODULE_ROOT/api"
uv sync --frozen
uv run pytest
uv run ruff check src tests
uv run mypy src tests
uv run python scripts/export_openapi.py --check
echo "[cloud] API checks passed"
