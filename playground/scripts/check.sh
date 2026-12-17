#!/usr/bin/env bash
set -euo pipefail

MODULE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$MODULE_ROOT/.." && pwd)"
TOOLS_PYTHON="$(uv python find "$(cat "$REPO_ROOT/.python-version")")"

"$REPO_ROOT/scripts/release/pack-renderer-web.sh" --if-stale >/dev/null
"$REPO_ROOT/scripts/release/pack-contracts-web.sh" --if-stale >/dev/null
"$REPO_ROOT/scripts/release/pack-aegis-runtime.sh" --if-stale >/dev/null
"$TOOLS_PYTHON" "$REPO_ROOT/scripts/ci/verify-playground-install.py"
CI=true corepack pnpm --dir "$MODULE_ROOT/web" install --frozen-lockfile

uv sync --directory "$MODULE_ROOT/service" --frozen
uv run --directory "$MODULE_ROOT/service" pytest \
  "$REPO_ROOT/scripts/ci/tests/test_verify_playground_install.py" \
  "$REPO_ROOT/scripts/ci/tests/test_record_client_installation.py" \
  "$REPO_ROOT/scripts/ci/tests/test_normalize_npm_archive.py"
uv run --directory "$MODULE_ROOT/service" pytest
uv run --directory "$MODULE_ROOT/service" mypy src tests
uv run --directory "$MODULE_ROOT/service" ruff check src tests
uv run --directory "$MODULE_ROOT/service" python scripts/bake_report_presets.py --check

corepack pnpm --dir "$MODULE_ROOT/web" typecheck
corepack pnpm --dir "$MODULE_ROOT/web" --filter @littlepress/playground-contracts typecheck
corepack pnpm --dir "$MODULE_ROOT/web" --filter @littlepress/playground-contracts test
# The package's own list of unit test files; playground-contracts.test.mjs fails when a file is missing from it.
corepack pnpm --dir "$MODULE_ROOT/web" test:unit
corepack pnpm --dir "$MODULE_ROOT/web" build
