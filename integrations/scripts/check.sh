#!/usr/bin/env bash
set -euo pipefail

MODULE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="$(mktemp -d)"
trap 'rm -rf "$DIST_DIR"' EXIT

# The in-process LP-MDX compiler (generation-core) and its typesetter assets must be built first.
# When scripts/ci/core.sh has already built Foundation's TypeScript packages in this run, reuse them.
FOUNDATION_TS="$MODULE_ROOT/../ui-foundation/surface/typescript"
if [ "${LITTLEPRESS_REUSE_BUILT:-0}" != "1" ] \
  || [ ! -d "$FOUNDATION_TS/packages/contracts/dist" ] \
  || [ ! -d "$FOUNDATION_TS/packages/renderer-web/dist" ] \
  || [ ! -d "$MODULE_ROOT/../ui-foundation/aegis/runtime/dist" ]; then
  CI=true corepack pnpm --dir "$FOUNDATION_TS" install --frozen-lockfile
  corepack pnpm --dir "$FOUNDATION_TS" --filter @littlepress/contracts --filter @littlepress/aegis --filter @littlepress/web build
fi
"$MODULE_ROOT/../generation/aegis-check/scripts/build.sh"
for dir in generation/typeset generation/answer; do
  CI=true corepack pnpm --dir "$MODULE_ROOT/../$dir" install --frozen-lockfile
done
"$MODULE_ROOT/../generation/answer-core/scripts/build-wasm.sh" --if-stale
corepack pnpm --dir "$MODULE_ROOT/../generation/answer" run build

CI=true corepack pnpm --dir "$MODULE_ROOT/typescript" install --frozen-lockfile
corepack pnpm --dir "$MODULE_ROOT/typescript" run check

# The DSH bundle is a separate workspace consumer, not part of the root SDK build.
corepack pnpm --dir "$MODULE_ROOT/typescript" --filter @littlepress/dsh run typecheck
corepack pnpm --dir "$MODULE_ROOT/typescript" --filter @littlepress/dsh run test
corepack pnpm --dir "$MODULE_ROOT/typescript" --filter @littlepress/dsh run build --out-dir "$DIST_DIR/littlepress-dsh"
corepack pnpm --dir "$MODULE_ROOT/typescript" pack --pack-destination "$DIST_DIR"

# The `langchain` and `adk` extras are installed for checks: their modules and tests are part
# of the gate, and tests prove the core package still imports without either.
uv sync --directory "$MODULE_ROOT/python" --frozen --extra langchain --extra adk
uv run --directory "$MODULE_ROOT/python" --extra langchain --extra adk ruff format --check .
uv run --directory "$MODULE_ROOT/python" --extra langchain --extra adk ruff check .
uv run --directory "$MODULE_ROOT/python" --extra langchain --extra adk mypy src examples
uv run --directory "$MODULE_ROOT/python" --extra langchain --extra adk pytest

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
# google-adk needs a newer pydantic than the core package's floor, so the floors are tested
# once without the `adk` extra's requirements and once with them.
uv run --directory "$MODULE_ROOT/python" --no-sync python - \
  "$FOUNDATION_WHEEL" "$SDK_WHEEL" "$DIST_DIR/customer-runtime.txt" \
  "$DIST_DIR/mature-before.txt" "$DIST_DIR/customer-runtime-no-adk.txt" <<'PYCOMPAT'
from datetime import datetime, timedelta, timezone
from email.parser import Parser
from pathlib import Path
import sys
import zipfile
requirements = set()
without_adk = set()
for wheel in sys.argv[1:3]:
    with zipfile.ZipFile(wheel) as archive:
        path = next(name for name in archive.namelist() if name.endswith(".dist-info/METADATA"))
        metadata = Parser().parsestr(archive.read(path).decode())
        for requirement in metadata.get_all("Requires-Dist", []):
            value, _, marker = requirement.partition(";")
            extra = marker.strip().replace('"', "'")
            if extra and extra not in {"extra == 'langchain'", "extra == 'adk'"}:
                raise ValueError(f"Customer floor check does not support marker: {marker}")
            requirements.add(value.strip())
            if extra != "extra == 'adk'":
                without_adk.add(value.strip())
Path(sys.argv[3]).write_text("\n".join(sorted(requirements)) + "\n")
Path(sys.argv[4]).write_text((datetime.now(timezone.utc) - timedelta(days=7)).isoformat())
Path(sys.argv[5]).write_text("\n".join(sorted(without_adk)) + "\n")
PYCOMPAT
for recipient_case in "lowest-direct langchain" "lowest-direct langchain,adk" "highest langchain,adk"; do
  read -r resolution extras <<<"$recipient_case"
  runtime="$DIST_DIR/customer-runtime.txt"
  if [ "$extras" = langchain ]; then
    runtime="$DIST_DIR/customer-runtime-no-adk.txt"
  fi
  recipient="$DIST_DIR/customer-$resolution-${extras/,/-}"
  uv venv "$recipient" --python "$(cat "$MODULE_ROOT/../.python-version")"
  uv pip install --python "$recipient/bin/python" --resolution "$resolution" \
    --exclude-newer "$(cat "$DIST_DIR/mature-before.txt")" \
    --requirement "$runtime" \
    "$FOUNDATION_WHEEL" "$SDK_WHEEL[$extras]" 'pytest==8.3.0' 'starlette==1.10.0'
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
