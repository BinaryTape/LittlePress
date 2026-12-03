#!/usr/bin/env bash
set -euo pipefail

MODULE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="$(mktemp -d)"
trap 'rm -rf "$DIST_DIR"' EXIT

# The in-process LP-MDX compiler (generation-core) and its typesetter assets must be built first.
CI=true corepack pnpm --dir "$MODULE_ROOT/../ui-foundation/surface/typescript" install --frozen-lockfile
corepack pnpm --dir "$MODULE_ROOT/../ui-foundation/surface/typescript" --filter @littlepress/contracts --filter @littlepress/aegis --filter @littlepress/web build
for dir in generation/aegis-check generation/typeset generation/answer; do
  corepack pnpm --dir "$MODULE_ROOT/../$dir" install --frozen-lockfile
done
corepack pnpm --dir "$MODULE_ROOT/../generation/aegis-check" run build
corepack pnpm --dir "$MODULE_ROOT/../generation/answer" run build

CI=true corepack pnpm --dir "$MODULE_ROOT/typescript" install --frozen-lockfile
corepack pnpm --dir "$MODULE_ROOT/typescript" run check

# The DSH bundle is a separate workspace consumer, not part of the root SDK build.
corepack pnpm --dir "$MODULE_ROOT/typescript" --filter @littlepress/dsh run typecheck
corepack pnpm --dir "$MODULE_ROOT/typescript" --filter @littlepress/dsh run test
corepack pnpm --dir "$MODULE_ROOT/typescript" --filter @littlepress/dsh run build --out-dir "$DIST_DIR/littlepress-dsh"
corepack pnpm --dir "$MODULE_ROOT/typescript" pack --pack-destination "$DIST_DIR"

# The MCP App server spike bundles the same compiler; its build writes only inside the package.
corepack pnpm --dir "$MODULE_ROOT/typescript" --filter @littlepress/mcp run typecheck
corepack pnpm --dir "$MODULE_ROOT/typescript" --filter @littlepress/mcp run test
corepack pnpm --dir "$MODULE_ROOT/typescript" --filter @littlepress/mcp run build

# The `langchain` extra is installed for checks: its module and tests are part of the gate,
# and one test proves the core package still imports without it.
uv sync --directory "$MODULE_ROOT/python" --frozen --extra langchain
uv run --directory "$MODULE_ROOT/python" --extra langchain ruff format --check .
uv run --directory "$MODULE_ROOT/python" --extra langchain ruff check .
uv run --directory "$MODULE_ROOT/python" --extra langchain mypy src examples
uv run --directory "$MODULE_ROOT/python" --extra langchain pytest

if [ "${HARNESS_WHEEL_MATRIX:-true}" != "true" ]; then
  echo "[harness] upstream-only cascade: skipping wheel compatibility matrix and example reinstall"
  exit 0
fi

"$MODULE_ROOT/scripts/check-example-published.sh"

uv build --directory "$MODULE_ROOT/python" --out-dir "$DIST_DIR"

# Exercise the customer BFF with installed wheels and both owners' frozen public dependencies.
EXAMPLE_ROOT="$MODULE_ROOT/examples/web-python-service"
uv build --directory "$MODULE_ROOT/../ui-foundation/surface/python" --wheel \
  --out-dir "$DIST_DIR/foundation"
FOUNDATION_WHEEL="$(find "$DIST_DIR/foundation" -maxdepth 1 -name '*.whl' -print -quit)"
SDK_WHEEL="$(find "$DIST_DIR" -maxdepth 1 -name '*.whl' -print -quit)"
test -n "$FOUNDATION_WHEEL" && test -n "$SDK_WHEEL"

# These are customer runtime recipients, not schema-export environments. Direct
# requirements come from the built wheels so lowest-direct tests the declared floors.
uv run --directory "$MODULE_ROOT/python" --no-sync python - \
  "$FOUNDATION_WHEEL" "$SDK_WHEEL" "$DIST_DIR/customer-runtime.txt" \
  "$DIST_DIR/mature-before.txt" <<'PYCOMPAT'
from datetime import datetime, timedelta, timezone
from email.parser import Parser
from pathlib import Path
import sys
import zipfile
requirements = set()
for wheel in sys.argv[1:3]:
    with zipfile.ZipFile(wheel) as archive:
        path = next(name for name in archive.namelist() if name.endswith(".dist-info/METADATA"))
        metadata = Parser().parsestr(archive.read(path).decode())
        for requirement in metadata.get_all("Requires-Dist", []):
            value, _, marker = requirement.partition(";")
            if marker and marker.strip() not in {"extra == 'langchain'", 'extra == "langchain"'}:
                raise ValueError(f"Customer floor check does not support marker: {marker}")
            requirements.add(value.strip())
Path(sys.argv[3]).write_text("\n".join(sorted(requirements)) + "\n")
Path(sys.argv[4]).write_text((datetime.now(timezone.utc) - timedelta(days=7)).isoformat())
PYCOMPAT
for resolution in lowest-direct highest; do
  recipient="$DIST_DIR/customer-$resolution"
  uv venv "$recipient" --python "$(cat "$MODULE_ROOT/../.python-version")"
  uv pip install --python "$recipient/bin/python" --resolution "$resolution" \
    --exclude-newer "$(cat "$DIST_DIR/mature-before.txt")" \
    --requirement "$DIST_DIR/customer-runtime.txt" \
    "$FOUNDATION_WHEEL" "$SDK_WHEEL[langchain]" 'pytest==8.3.0' 'starlette==0.40.0'
  uv pip check --python "$recipient/bin/python"
  (
    cd "$DIST_DIR"
    "$recipient/bin/python" -m pytest "$MODULE_ROOT/../ui-foundation/surface/python/tests" -q \
      -k 'not test_canonical_and_packaged_schema_match_models'
    "$recipient/bin/python" -m pytest "$MODULE_ROOT/python/tests" -q
  )
done
uv export --directory "$MODULE_ROOT/python" --frozen --no-dev --no-emit-project \
  --no-emit-package littlepress-contracts --no-hashes \
  --output-file "$DIST_DIR/sdk-runtime-constraints.txt" >/dev/null
# The example locks the published packages; install this checkout's wheels in their place.
uv sync --directory "$EXAMPLE_ROOT" --frozen \
  --no-install-package littlepress-contracts --no-install-package littlepress-integrations
uv pip install --python "$EXAMPLE_ROOT/.venv/bin/python" \
  --constraint "$DIST_DIR/sdk-runtime-constraints.txt" "$FOUNDATION_WHEEL" "$SDK_WHEEL"
uv pip check --python "$EXAMPLE_ROOT/.venv/bin/python"
uv run --directory "$EXAMPLE_ROOT" --no-sync ruff format --check app.py store.py tests
uv run --directory "$EXAMPLE_ROOT" --no-sync ruff check app.py store.py tests
uv run --directory "$EXAMPLE_ROOT" --no-sync mypy app.py store.py tests
uv run --directory "$EXAMPLE_ROOT" --no-sync pytest
