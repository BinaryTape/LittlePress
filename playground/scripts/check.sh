#!/usr/bin/env bash
set -euo pipefail

MODULE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$MODULE_ROOT/.." && pwd)"
TOOLS_PYTHON="$(uv python find "$(cat "$REPO_ROOT/.python-version")")"

"$REPO_ROOT/scripts/release/pack-renderer-web.sh" >/dev/null
corepack pnpm --dir "$REPO_ROOT/ui-foundation/surface/typescript" \
  --filter @littlepress/ui-foundation-contracts build
corepack pnpm --dir "$REPO_ROOT/ui-foundation/surface/typescript" \
  --filter @littlepress/ui-foundation-contracts pack \
  --pack-destination "$REPO_ROOT/build/packages" >/dev/null
"$TOOLS_PYTHON" "$REPO_ROOT/scripts/release/normalize-npm-archive.py" \
  "$REPO_ROOT/build/packages/littlepress-ui-foundation-contracts-1.0.0.tgz"
"$REPO_ROOT/scripts/release/pack-aegis-runtime.sh" >/dev/null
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
