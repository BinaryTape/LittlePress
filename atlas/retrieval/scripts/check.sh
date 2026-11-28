#!/usr/bin/env bash
set -euo pipefail

MODULE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$MODULE_ROOT"

uv sync --frozen
uv run pytest
uv run ruff check src tests
uv run mypy src tests
