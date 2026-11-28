#!/usr/bin/env bash
# Cloud checks, used by core.sh: the API checks (server/scripts/check.sh) and, unless
# CI_CLOUD_FULL=false (an upstream-only cascade in core.sh), the on-prem installer tests.
# Runs need no database: the API keeps its runs in memory.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

"$REPO_ROOT/server/scripts/check.sh"

if [ "${CI_CLOUD_FULL:-true}" != "true" ]; then
  echo "[cloud] upstream-only cascade: API checks only (skipping the on-prem installer tests)"
  exit 0
fi

# The on-prem installer; the Compose checks need Docker Compose v2.
command -v docker >/dev/null || { echo "Cloud installer checks require Docker." >&2; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "Cloud installer checks require Docker Compose v2." >&2; exit 1; }
uv run --directory "$REPO_ROOT/server/api" --frozen pytest ../infra/onprem/tests
uv run --directory "$REPO_ROOT/server/api" --frozen ruff check ../infra/onprem/tests ../infra/onprem/bundle/admin.py
uv run --directory "$REPO_ROOT/server/api" --frozen mypy ../infra/onprem/tests
