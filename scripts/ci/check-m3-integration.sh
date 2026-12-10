#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
PYTHON_BIN="$(uv python find "$(cat "$REPO_ROOT/.python-version")")"
PORT="${LITTLEPRESS_M3_INTEGRATION_PORT:-$($PYTHON_BIN -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')}"
BASE_URL="http://127.0.0.1:$PORT"
mkdir -p "$REPO_ROOT/tmp"
LOG_FILE="$(mktemp "$REPO_ROOT/tmp/m3-cloud.XXXXXX.log")"
CLOUD_PID=""
CLIENT_MANIFEST="${LITTLEPRESS_CLIENT_MANIFEST:-}"
CLIENT_VALIDATION=""

if [ -n "$CLIENT_MANIFEST" ]; then
  CLIENT_VALIDATION="$(python3 "$REPO_ROOT/scripts/release/validate-client-artifacts.py" \
    --repo "$REPO_ROOT" "$CLIENT_MANIFEST")"
fi

cleanup() {
  if [ -n "$CLOUD_PID" ]; then
    kill "$CLOUD_PID" >/dev/null 2>&1 || true
    wait "$CLOUD_PID" >/dev/null 2>&1 || true
  fi
  rm -f "$LOG_FILE"
}
trap cleanup EXIT INT TERM

# Every client request in this check explicitly selects the deterministic offline engine.
# Override any local model configuration so this check cannot reach a provider.
export LITTLEPRESS_MODEL_BASE_URL= LITTLEPRESS_MODEL= LITTLEPRESS_MODEL_API_KEY=
export LITTLEPRESS_MODEL_REASONING_EFFORT= LITTLEPRESS_REPORT_MODEL= LITTLEPRESS_REPORT_REASONING_EFFORT=
export LITTLEPRESS_TOKEN="m3-integration-token-0001"
LITTLEPRESS_HOST=127.0.0.1 PORT="$PORT" uv run --directory "$REPO_ROOT/server/api" \
  python -m littlepress_api.server >"$LOG_FILE" 2>&1 &
CLOUD_PID=$!

ready=""
for _ in $(seq 1 80); do
  if curl --fail --silent --show-error "$BASE_URL/health" >/dev/null 2>&1; then
    ready=1
    break
  fi
  if ! kill -0 "$CLOUD_PID" >/dev/null 2>&1; then
    break
  fi
  sleep 0.1
done

if [ -z "$ready" ]; then
  printf '[check-m3-integration] Cloud failed to become ready.\n' >&2
  tail -n 80 "$LOG_FILE" >&2 || true
  exit 1
fi

# A clean runner needs the browser and Linux libraries before exercising real DOM clicks.
# Self-hosted Linux runners without passwordless sudo rely on pre-installed system libraries.
if [ "$(uname -s)" = Linux ]; then
  if [ "$(id -u)" -eq 0 ] || sudo -n true >/dev/null 2>&1; then
    node "$REPO_ROOT/integrations/typescript/node_modules/playwright/cli.js" install --with-deps chromium
  else
    printf '[check-m3-integration] Skipping Playwright --with-deps (non-root without passwordless sudo); relying on pre-installed host system libraries.\n'
    node "$REPO_ROOT/integrations/typescript/node_modules/playwright/cli.js" install chromium
  fi
else
  node "$REPO_ROOT/integrations/typescript/node_modules/playwright/cli.js" install chromium
fi
node "$REPO_ROOT/integrations/typescript/test/m3-cloud-dsh.integration.mjs" "$BASE_URL"
uv run --directory "$REPO_ROOT/integrations/python" \
  python tests/m3_report_integration.py "$BASE_URL"
# The LangChain demo is the partner-facing example; running it here keeps it working.
DEMO_OUT="$(mktemp -d)"
LITTLEPRESS_API_KEY="m3-integration-token-0001" uv run --directory "$REPO_ROOT/integrations/python" \
  --extra langchain python examples/langchain/run_demo.py \
  --base-url "$BASE_URL" --engine offline --out "$DEMO_OUT" --check
# The Google ADK example uses a scripted model, so it compiles a real answer without a model key.
LITTLEPRESS_API_KEY="m3-integration-token-0001" uv run --directory "$REPO_ROOT/integrations/python" \
  --extra adk python examples/adk/run_adk_demo.py \
  --base-url "$BASE_URL" --out "$DEMO_OUT" --check
rm -rf "$DEMO_OUT"

if [ -n "$CLIENT_VALIDATION" ]; then
  FOUNDATION_WHEEL="$(jq -r '.artifacts["foundation-wheel"].path' <<<"$CLIENT_VALIDATION")"
  PYTHON_SDK_WHEEL="$(jq -r '.artifacts["python-sdk-wheel"].path' <<<"$CLIENT_VALIDATION")"
  LANGCHAIN_OUTPUT="$(
    LITTLEPRESS_API_BASE_URL="$BASE_URL" \
      LITTLEPRESS_API_TOKEN="m3-integration-token-0001" \
      uv run --isolated --no-project --python 3.13 \
      --with "$FOUNDATION_WHEEL" --with "$PYTHON_SDK_WHEEL[langchain]" \
      python "$REPO_ROOT/integrations/examples/web-python-service/langchain_fixed_material.py"
  )"
  jq -e '.report.status == "ready" and (.report.report.body.messages | length > 0)' \
    <<<"$LANGCHAIN_OUTPUT" >/dev/null
  printf '[check-m3-integration] Installed client wheels -> LangChain offline Report passed.\n'
fi
