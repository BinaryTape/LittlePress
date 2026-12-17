#!/usr/bin/env bash
set -euo pipefail

MODULE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$MODULE_ROOT/.." && pwd)"
DIST_DIR="$(mktemp -d)"
cleanup() {
  wait 2>/dev/null || true
  rm -rf "$DIST_DIR"
}
trap cleanup EXIT

# The in-process LP-MDX compiler (generation-core) and its typesetter assets must be built first.
# When scripts/ci/core.sh has already built Foundation's TypeScript packages in this run, reuse them.
FOUNDATION_TS="$REPO_ROOT/ui-foundation/surface/typescript"
if [ "${LITTLEPRESS_REUSE_FOUNDATION_TS:-0}" != "1" ] \
  || [ ! -d "$FOUNDATION_TS/packages/contracts/dist" ] \
  || [ ! -d "$FOUNDATION_TS/packages/renderer-web/dist" ] \
  || [ ! -d "$REPO_ROOT/ui-foundation/aegis/runtime/dist" ]; then
  CI=true corepack pnpm --dir "$FOUNDATION_TS" install --frozen-lockfile
  corepack pnpm --dir "$FOUNDATION_TS" --filter @littlepress/contracts --filter @littlepress/aegis --filter @littlepress/web build
fi
"$REPO_ROOT/generation/aegis-check/scripts/build.sh"
if [ "${LITTLEPRESS_REUSE_GENERATION_ANSWER:-0}" != "1" ] \
  || [ ! -d "$REPO_ROOT/generation/typeset/node_modules" ] \
  || [ ! -d "$REPO_ROOT/generation/answer/dist" ]; then
  for dir in generation/typeset generation/answer; do
    CI=true corepack pnpm --dir "$REPO_ROOT/$dir" install --frozen-lockfile
  done
  "$REPO_ROOT/generation/answer-core/scripts/build-wasm.sh" --if-stale
  corepack pnpm --dir "$REPO_ROOT/generation/answer" run build
else
  "$REPO_ROOT/generation/answer-core/scripts/build-wasm.sh" --if-stale
fi

# Run the independent TypeScript (SDK + DSH) and Python SDK checks in parallel.
TS_LOG="$DIST_DIR/ts-checks.log"
PY_LOG="$DIST_DIR/py-checks.log"

(
  CI=true corepack pnpm --dir "$MODULE_ROOT/typescript" install --frozen-lockfile
  corepack pnpm --dir "$MODULE_ROOT/typescript" run check
  # The DSH bundle is a separate workspace consumer, not part of the root SDK build.
  corepack pnpm --dir "$MODULE_ROOT/typescript" --filter @littlepress/dsh run typecheck
  corepack pnpm --dir "$MODULE_ROOT/typescript" --filter @littlepress/dsh run test
  corepack pnpm --dir "$MODULE_ROOT/typescript" --filter @littlepress/dsh run build --out-dir "$DIST_DIR/littlepress-dsh"
  corepack pnpm --dir "$MODULE_ROOT/typescript" pack --pack-destination "$DIST_DIR"
) >"$TS_LOG" 2>&1 &
TS_PID=$!

(
  # The `langchain` and `adk` extras are installed for checks: their modules and tests are part
  # of the gate, and tests prove the core package still imports without either.
  uv sync --directory "$MODULE_ROOT/python" --frozen --extra langchain --extra adk
  uv run --directory "$MODULE_ROOT/python" --no-sync ruff format --check .
  uv run --directory "$MODULE_ROOT/python" --no-sync ruff check .
  uv run --directory "$MODULE_ROOT/python" --no-sync mypy src examples
  uv run --directory "$MODULE_ROOT/python" --no-sync python "$REPO_ROOT/scripts/ci/run-pytest-parallel.py"
) >"$PY_LOG" 2>&1 &
PY_PID=$!

TS_RC=0
PY_RC=0
wait "$TS_PID" || TS_RC=$?
wait "$PY_PID" || PY_RC=$?
cat "$TS_LOG"
cat "$PY_LOG"
[ "$TS_RC" -eq 0 ] || exit "$TS_RC"
[ "$PY_RC" -eq 0 ] || exit "$PY_RC"

if [ "${HARNESS_WHEEL_MATRIX:-true}" != "true" ]; then
  echo "[harness] upstream-only cascade: skipping wheel compatibility matrix and example reinstall"
  exit 0
fi

# Build both wheels and run the published-example check concurrently.
EXAMPLE_ROOT="$MODULE_ROOT/examples/web-python-service"
PUB_LOG="$DIST_DIR/example-published.log"
mkdir -p "$DIST_DIR/foundation"

uv build --directory "$MODULE_ROOT/python" --out-dir "$DIST_DIR" >/dev/null &
SDK_BUILD_PID=$!
uv build --directory "$REPO_ROOT/ui-foundation/surface/python" --wheel \
  --out-dir "$DIST_DIR/foundation" >/dev/null &
FOUNDATION_BUILD_PID=$!
"$MODULE_ROOT/scripts/check-example-published.sh" >"$PUB_LOG" 2>&1 &
PUB_PID=$!

SDK_BUILD_RC=0
FOUNDATION_BUILD_RC=0
wait "$SDK_BUILD_PID" || SDK_BUILD_RC=$?
wait "$FOUNDATION_BUILD_PID" || FOUNDATION_BUILD_RC=$?
if [ "$SDK_BUILD_RC" -ne 0 ] || [ "$FOUNDATION_BUILD_RC" -ne 0 ]; then
  wait "$PUB_PID" || true
  cat "$PUB_LOG"
  [ "$SDK_BUILD_RC" -eq 0 ] || exit "$SDK_BUILD_RC"
  exit "$FOUNDATION_BUILD_RC"
fi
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

# Run the 3 isolated customer compatibility recipients in parallel (each uses its own venv).
PYTHON_VERSION="$(cat "$REPO_ROOT/.python-version")"
MATRIX_PIDS=()
MATRIX_LOGS=()
for recipient_case in "lowest-direct langchain" "lowest-direct langchain,adk" "highest langchain,adk"; do
  read -r resolution extras <<<"$recipient_case"
  runtime="$DIST_DIR/customer-runtime.txt"
  if [ "$extras" = langchain ]; then
    runtime="$DIST_DIR/customer-runtime-no-adk.txt"
  fi
  slug="$resolution-${extras/,/-}"
  recipient="$DIST_DIR/customer-$slug"
  log_file="$DIST_DIR/matrix-$slug.log"
  MATRIX_LOGS+=("$log_file")
  (
    uv venv "$recipient" --python "$PYTHON_VERSION"
    uv pip install --python "$recipient/bin/python" --resolution "$resolution" \
      --exclude-newer "$(cat "$DIST_DIR/mature-before.txt")" \
      --requirement "$runtime" \
      "$FOUNDATION_WHEEL" "${SDK_WHEEL}[$extras]" 'pytest==8.3.0' 'starlette==1.10.0'
    uv pip check --python "$recipient/bin/python"
    cd "$DIST_DIR"
    "$recipient/bin/python" -m pytest -o "cache_dir=$recipient/pytest-cache-f" \
      "$REPO_ROOT/ui-foundation/surface/python/tests" -q \
      -k 'not test_canonical_and_packaged_schema_match_models'
    "$recipient/bin/python" -m pytest -o "cache_dir=$recipient/pytest-cache-i" \
      "$MODULE_ROOT/python/tests" -q
  ) >"$log_file" 2>&1 &
  MATRIX_PIDS+=("$!")
done

PUB_RC=0
wait "$PUB_PID" || PUB_RC=$?
cat "$PUB_LOG"

EXAMPLE_RC=0
if [ "$PUB_RC" -eq 0 ]; then
  # Exercise the customer BFF with installed wheels while the matrix finishes.
  set +e
  (
    set -euo pipefail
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
  )
  EXAMPLE_RC=$?
  set -e
fi

MATRIX_RC=0
for idx in "${!MATRIX_PIDS[@]}"; do
  rc=0
  wait "${MATRIX_PIDS[$idx]}" || rc=$?
  cat "${MATRIX_LOGS[$idx]}"
  if [ "$rc" -ne 0 ] && [ "$MATRIX_RC" -eq 0 ]; then
    MATRIX_RC=$rc
  fi
done
[ "$PUB_RC" -eq 0 ] || exit "$PUB_RC"
[ "$EXAMPLE_RC" -eq 0 ] || exit "$EXAMPLE_RC"
[ "$MATRIX_RC" -eq 0 ] || exit "$MATRIX_RC"
