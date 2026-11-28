#!/usr/bin/env bash
set -euo pipefail

MODULE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="$(mktemp -d)"
trap 'rm -rf "$DIST_DIR"' EXIT
cd "$MODULE_ROOT"

uv sync --frozen
# The formula typesetter (generation/typeset) runs in-process in the answer compiler.
CI=true corepack pnpm --dir "$MODULE_ROOT/typeset" install --frozen-lockfile
corepack pnpm --dir "$MODULE_ROOT/typeset" test
# The TypeScript LP-MDX answer compiler (generation/answer) is installed, built and tested here. It links the contracts package, the
# typesetter (installed above) and the Aegis checker, which is built here for it.
"$MODULE_ROOT/aegis-check/scripts/build.sh"
CI=true corepack pnpm --dir "$MODULE_ROOT/answer" install --frozen-lockfile
corepack pnpm --dir "$MODULE_ROOT/answer" test
uv run pytest
uv run ruff check src tests
uv run mypy src tests
uv build --out-dir "$DIST_DIR"

# The Aegis checker (generation/aegis-check, owned by this module) has Node tests that are its only executable coverage;
# the uv steps above never load them. Foundation's TypeScript dist is already built
# by the caller (scripts/ci/core.sh) as this module's prerequisite.
CI=true corepack pnpm --dir "$MODULE_ROOT/aegis-check" install --frozen-lockfile
corepack pnpm --dir "$MODULE_ROOT/aegis-check" test
