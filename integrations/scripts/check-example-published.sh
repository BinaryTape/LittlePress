#!/usr/bin/env bash
# Install and test the web + Python example the way a clone does: LittlePress packages come from
# the published PyPI and npm releases pinned in its lockfiles, not from this checkout. This catches
# example code that already relies on unreleased SDK changes.
set -euo pipefail

EXAMPLE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../examples/web-python-service" && pwd)"

# Reinstall so wheels left by an earlier local-wheel check cannot stand in for the registry.
uv sync --directory "$EXAMPLE_ROOT" --frozen \
  --reinstall-package littlepress-contracts --reinstall-package littlepress-integrations
uv run --directory "$EXAMPLE_ROOT" --no-sync python - <<'PY'
from importlib.metadata import distribution

for name in ("littlepress-contracts", "littlepress-integrations"):
    if distribution(name).read_text("direct_url.json") is not None:
        raise SystemExit(f"{name} was not installed from the package registry.")
PY
uv run --directory "$EXAMPLE_ROOT" --no-sync mypy app.py store.py telemetry.py tests
uv run --directory "$EXAMPLE_ROOT" --no-sync pytest -q

CI=true corepack pnpm --dir "$EXAMPLE_ROOT/frontend" install --frozen-lockfile
corepack pnpm --dir "$EXAMPLE_ROOT/frontend" run build
