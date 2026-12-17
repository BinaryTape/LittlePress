#!/usr/bin/env bash
set -euo pipefail

# Xcode 26's `strip` can leave the answer-core extension's LINKEDIT string pool misaligned, which
# dyld rejects; macOS linkers leave DWARF out anyway, so skip the release strip step there (as
# scripts/bootstrap.sh does) whenever this script rebuilds the extension.
if [[ "$(uname -s)" == "Darwin" ]]; then
  export CARGO_PROFILE_RELEASE_STRIP=none
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
WORK_DIR="$(mktemp -d)"
cleanup() {
  wait 2>/dev/null || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

mkdir -p "$WORK_DIR/python/foundation" "$WORK_DIR/python/atlas" \
  "$WORK_DIR/python/generation" "$WORK_DIR/python/answer-core" "$WORK_DIR/python/integrations" \
  "$WORK_DIR/logs"

# Build all 5 Python distributions concurrently into separate output directories.
BUILD_PIDS=()
(cd "$REPO_ROOT/ui-foundation/surface/python" && uv build --out-dir "$WORK_DIR/python/foundation") >"$WORK_DIR/logs/build-foundation.log" 2>&1 &
BUILD_PIDS+=("$!")
(cd "$REPO_ROOT/atlas/retrieval" && uv build --out-dir "$WORK_DIR/python/atlas") >"$WORK_DIR/logs/build-atlas.log" 2>&1 &
BUILD_PIDS+=("$!")
(cd "$REPO_ROOT/generation" && uv build --out-dir "$WORK_DIR/python/generation") >"$WORK_DIR/logs/build-generation.log" 2>&1 &
BUILD_PIDS+=("$!")
# The generation wheel depends on the Rust answer core, which lives in its own maturin
# project and is not on any index, so build its platform wheel beside the others.
(cd "$REPO_ROOT/generation/answer-core" && uv build --wheel --out-dir "$WORK_DIR/python/answer-core") >"$WORK_DIR/logs/build-answer-core.log" 2>&1 &
BUILD_PIDS+=("$!")
(cd "$REPO_ROOT/integrations/python" && uv build --out-dir "$WORK_DIR/python/integrations") >"$WORK_DIR/logs/build-integrations.log" 2>&1 &
BUILD_PIDS+=("$!")

BUILD_RC=0
for pid in "${BUILD_PIDS[@]}"; do
  rc=0
  wait "$pid" || rc=$?
  if [ "$rc" -ne 0 ] && [ "$BUILD_RC" -eq 0 ]; then
    BUILD_RC=$rc
  fi
done
if [ "$BUILD_RC" -ne 0 ]; then
  cat "$WORK_DIR"/logs/build-*.log >&2
  exit "$BUILD_RC"
fi

FOUNDATION_WHEEL=$(find "$WORK_DIR/python/foundation" -name '*.whl' -print -quit)
FOUNDATION_SDIST=$(find "$WORK_DIR/python/foundation" -name '*.tar.gz' -print -quit)
ATLAS_WHEEL=$(find "$WORK_DIR/python/atlas" -name '*.whl' -print -quit)
GENERATION_WHEEL=$(find "$WORK_DIR/python/generation" -name '*.whl' -print -quit)
ANSWER_CORE_WHEEL=$(find "$WORK_DIR/python/answer-core" -name '*.whl' -print -quit)
INTEGRATIONS_WHEEL=$(find "$WORK_DIR/python/integrations" -name '*.whl' -print -quit)
INTEGRATIONS_SDIST=$(find "$WORK_DIR/python/integrations" -name '*.tar.gz' -print -quit)

for artifact in "$FOUNDATION_WHEEL" "$FOUNDATION_SDIST" "$ATLAS_WHEEL" \
  "$GENERATION_WHEEL" "$ANSWER_CORE_WHEEL" "$INTEGRATIONS_WHEEL" "$INTEGRATIONS_SDIST"; do
  test -n "$artifact"
  test -f "$artifact"
done

uv run --isolated --no-project python "$SCRIPT_DIR/check-contract-wheel-boundary.py" \
  "$FOUNDATION_WHEEL" "$INTEGRATIONS_WHEEL"

# Run the isolated Python wheel/sdist import checks concurrently (each uses its own ephemeral venv).
PY_CHECK_PIDS=()
PY_CHECK_LOGS=()
run_py_check() {
  local name="$1"
  shift
  local log_file="$WORK_DIR/logs/py-$name.log"
  PY_CHECK_LOGS+=("$log_file")
  (cd "$WORK_DIR" && "$@") >"$log_file" 2>&1 &
  PY_CHECK_PIDS+=("$!")
}

run_py_check foundation-whl uv run --isolated --no-project --with "$FOUNDATION_WHEEL" python -c \
  'import importlib.util; from importlib.metadata import distribution; from littlepress_contracts.catalog import base_catalog_manifest, catalog_schema, catalog_icon_names, style_pack_choices; assert len(base_catalog_manifest().components) == 43; assert len(catalog_schema()["components"]) == 72; assert len(catalog_icon_names()) == 1778; assert style_pack_choices(); assert importlib.util.find_spec("littlepress_contracts.compiler") is None; assert importlib.util.find_spec("littlepress_contracts.authoring") is None; assert importlib.util.find_spec("littlepress_contracts.generator") is None; assert all(entry.name != "littlepress-lite" for entry in distribution("littlepress-contracts").entry_points)'
run_py_check foundation-sdist uv run --isolated --no-project --python 3.11 --with "$FOUNDATION_SDIST" python -c \
  'import importlib.util; from importlib.metadata import distribution; from littlepress_contracts.catalog import base_catalog_manifest, catalog_schema, catalog_icon_names, style_pack_choices; assert len(base_catalog_manifest().components) == 43; assert len(catalog_schema()["components"]) == 72; assert len(catalog_icon_names()) == 1778; assert style_pack_choices(); assert importlib.util.find_spec("littlepress_contracts.compiler") is None; assert importlib.util.find_spec("littlepress_contracts.authoring") is None; assert importlib.util.find_spec("littlepress_contracts.generator") is None; assert all(entry.name != "littlepress-lite" for entry in distribution("littlepress-contracts").entry_points)'
run_py_check atlas env -u LITTLEPRESS_ICON_MODEL_PATH uv run --isolated --no-project \
  --with "$FOUNDATION_WHEEL" --with "$ATLAS_WHEEL" python -c \
  'from littlepress_atlas import atlas_export, prewarm_icon_subsystem; assert prewarm_icon_subsystem().vector_status == "unavailable"; assert atlas_export()["components"]'
run_py_check generation uv run --isolated --no-project --with "$FOUNDATION_WHEEL" --with "$ATLAS_WHEEL" \
  --with "$ANSWER_CORE_WHEEL" --with "$GENERATION_WHEEL" python -c \
  'from littlepress_generation import CommercialSurfaceGenerator, ReportGenerator, DiagnosticCheckpoint, installed_catalogs; assert installed_catalogs()'
for python_version in 3.11 3.13; do
  run_py_check "integrations-$python_version" uv run --isolated --no-project --python "$python_version" \
    --with "$FOUNDATION_WHEEL" --with "$INTEGRATIONS_WHEEL" python -c \
    'import importlib.util; from littlepress_integrations import CatalogTarget, CloudGenerator, CloudReportClient; assert CatalogTarget and CloudGenerator and CloudReportClient; assert importlib.util.find_spec("littlepress_integrations.mode") is None; assert importlib.util.find_spec("littlepress_generation") is None; assert importlib.util.find_spec("littlepress_atlas") is None; assert importlib.util.find_spec("littlepress_api") is None'
done
run_py_check integrations-langchain uv run --isolated --no-project --python 3.13 \
  --with "$FOUNDATION_WHEEL" --with "${INTEGRATIONS_WHEEL}[langchain]" python -c \
  'from littlepress_integrations.langchain import widget_node, report_node; assert widget_node and report_node'
run_py_check integrations-adk uv run --isolated --no-project --python 3.13 \
  --with "$FOUNDATION_WHEEL" --with "${INTEGRATIONS_WHEEL}[adk]" python -c \
  'import importlib.util; from littlepress_integrations.adk import answer_callback, stream_answer; assert answer_callback and stream_answer; assert importlib.util.find_spec("langchain_core") is None'
run_py_check integrations-sdist uv run --isolated --no-project --python 3.11 --with "$FOUNDATION_WHEEL" \
  --with "$INTEGRATIONS_SDIST" python -c \
  'import importlib.util; import littlepress_integrations; assert littlepress_integrations.__all__; assert importlib.util.find_spec("littlepress_integrations.mode") is None'

FOUNDATION_PACKS="$WORK_DIR/typescript/foundation"
HARNESS_PACKS="$WORK_DIR/typescript/integrations"
INSTALL_DIR="$WORK_DIR/typescript/install"
mkdir -p "$FOUNDATION_PACKS" "$HARNESS_PACKS" "$INSTALL_DIR"

FOUNDATION_TS="$REPO_ROOT/ui-foundation/surface/typescript"
if [ "${LITTLEPRESS_REUSE_FOUNDATION_TS:-0}" != "1" ] \
  || [ ! -d "$FOUNDATION_TS/packages/contracts/dist" ] \
  || [ ! -d "$FOUNDATION_TS/packages/renderer-web/dist" ]; then
  (cd "$FOUNDATION_TS" && corepack pnpm build)
fi
(
  cd "$FOUNDATION_TS"
  corepack pnpm --filter @littlepress/contracts pack --pack-destination "$FOUNDATION_PACKS" >/dev/null
  corepack pnpm --filter @littlepress/web pack --pack-destination "$FOUNDATION_PACKS" >/dev/null
)
(
  cd "$REPO_ROOT/integrations/typescript"
  if [ "${LITTLEPRESS_REUSE_INTEGRATIONS_TS:-0}" != "1" ] || [ ! -d dist ]; then
    corepack pnpm run build
  fi
  corepack pnpm pack --pack-destination "$HARNESS_PACKS" >/dev/null
)

for package_file in "$FOUNDATION_PACKS"/*.tgz "$HARNESS_PACKS"/*.tgz; do
  if tar -xOf "$package_file" package/package.json | grep -Eq '"(workspace:|link:|file:)'; then
    echo "path-based dependency leaked into $package_file" >&2
    exit 1
  fi
done

CONTRACTS_PACK="$FOUNDATION_PACKS/littlepress-contracts-1.2.0.tgz"
RENDERER_PACK="$FOUNDATION_PACKS/littlepress-web-1.2.0.tgz"
TYPESCRIPT_SDK_PACK="$HARNESS_PACKS/littlepress-integrations-1.2.0.tgz"

# Existing checkout builds must not ship retired implementation files left in dist.
for package_file in "$CONTRACTS_PACK" "$TYPESCRIPT_SDK_PACK"; do
  if tar -tf "$package_file" | grep -E '^package/dist/(authoring|compiler|projection|mode)\.|^package/dist/generated/widgetLpmlSpec\.' >/dev/null; then
    echo "retired generation implementation leaked into $package_file" >&2
    exit 1
  fi
done

# Run the isolated TypeScript SDK, React 18/19 renderer, and package-host checks in parallel.
TS_CHECK_PIDS=()
TS_CHECK_LOGS=()

# A TypeScript backend receives only its contracts and SDK tarballs. Installing extra
# packages here would hide a missing SDK dependency.
TS_CHECK_LOGS+=("$WORK_DIR/logs/ts-sdk.log")
(
  mkdir -p "$INSTALL_DIR/typescript-sdk"
  cd "$INSTALL_DIR/typescript-sdk"
  npm install --ignore-scripts --no-audit --no-fund --no-package-lock \
    "$CONTRACTS_PACK" "$TYPESCRIPT_SDK_PACK" >/dev/null
  node --input-type=module <<'NODE'
import assert from "node:assert/strict";
import { CloudGenerator } from "@littlepress/integrations/cloud";
import { validateContract } from "@littlepress/contracts";

const request = {
  contract_version: "1.0",
  request_id: "package_widget_001",
  question: "Show today's queue.",
  data: { waiting: 7 },
  actions: { allowed: [], required: [] },
  locale: "en",
  footprint: "medium",
  state: "success",
  chrome: { frame: "card", section_dividers: "subtle", item_dividers: "inset" },
  render_target: {
    protocol: "a2ui",
    protocol_version: "1.0",
    catalog: { id: "https://littlepress.ai/catalogs/base", version: "0.1" },
    capabilities: [],
  },
};
assert.deepEqual(validateContract("GenerateRequest", request), []);

function operation() {
  return Response.json({
    run_id: "package_run_001",
    request_id: request.request_id,
    event_url: "/v1/widget-generations/package_run_001/events",
    status_url: "/v1/widget-generations/package_run_001",
  }, { status: 202 });
}

function stream(events) {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
  return new Response(body, {
    headers: { "Content-Type": "text/event-stream" },
  });
}

async function collect(events) {
  const collected = [];
  for await (const event of events) collected.push(event);
  return collected;
}

const completed = {
  contract_version: "1.0",
  event: "completed",
  request_id: request.request_id,
  run_id: "package_run_001",
  sequence: 0,
  stage: "completed",
  artifact: {
    contract_version: "1.0",
    artifact_id: "package_artifact_001",
    request_id: request.request_id,
    run_id: "package_run_001",
    surface_id: "package_surface_001",
    revision: 0,
    protocol: {
      version: "v1.0",
      schema: "agent_to_renderer",
      schema_commit: "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
      media_type: "application/a2ui+json",
    },
    catalog: request.render_target.catalog,
    messages: [{
      version: "v1.0",
      createSurface: {
        surfaceId: "package_surface_001",
        catalogId: request.render_target.catalog.id,
        sendDataModel: true,
        components: [{ id: "root", component: "lp.text", text: "Queue ready" }],
      },
    }],
    source: { id: "littlepress.package-check", version: "1" },
  },
};

const generated = await collect(new CloudGenerator({
  baseUrl: "https://cloud.example.test",
  fetch: async (_url, init) => init.method === "POST" ? operation() : stream([completed]),
}).generate(request));
assert.deepEqual(generated.map((event) => event.event), ["completed"]);

const controller = new AbortController();
let enterEventFetch;
const eventFetchStarted = new Promise((resolve) => { enterEventFetch = resolve; });
let cancelled = false;
const cancelling = collect(new CloudGenerator({
  baseUrl: "https://cloud.example.test",
  fetch: async (url, init) => {
    if (url.endsWith("/cancel")) {
      cancelled = true;
      return Response.json({ status: "cancelled" });
    }
    if (init.method === "POST") return operation();
    enterEventFetch();
    return new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal.reason), { once: true });
    });
  },
}).generate(request, controller.signal));
await eventFetchStarted;
const reason = new DOMException("package consumer cancelled", "AbortError");
controller.abort(reason);
await assert.rejects(cancelling, (error) => error === reason);
assert.equal(cancelled, true);
NODE
  test ! -e node_modules/@littlepress/web
) >"$WORK_DIR/logs/ts-sdk.log" 2>&1 &
TS_CHECK_PIDS+=("$!")

# A Web Host receives only the renderer tarball and React. Test both supported React majors and
# every public renderer entry point without installing contracts or SDK packages.
for react_version in 18.3.1 19.3.0; do
  TS_CHECK_LOGS+=("$WORK_DIR/logs/react-$react_version.log")
  (
    mkdir -p "$INSTALL_DIR/react-$react_version"
    cd "$INSTALL_DIR/react-$react_version"
    npm install --ignore-scripts --no-audit --no-fund --no-package-lock \
      "$RENDERER_PACK" "react@$react_version" >/dev/null
    REACT_VERSION="$react_version" node --input-type=module -e \
      'const { version } = await import("react"); if (version !== process.env.REACT_VERSION) throw new Error(`installed react ${version}`); await import("@littlepress/web"); await import("@littlepress/web/react"); await import("@littlepress/web/internal/dsh"); await import("@littlepress/web/internal/relationship-graph")'
    test ! -e node_modules/@littlepress/contracts
    test ! -e node_modules/@littlepress/integrations
    test -f node_modules/@littlepress/web/dist/styles/renderer.css
    test -f node_modules/@littlepress/web/LICENSE
    test -f node_modules/@littlepress/web/NOTICE
    test -f node_modules/@littlepress/web/licenses/LUCIDE-LICENSE.txt
  ) >"$WORK_DIR/logs/react-$react_version.log" 2>&1 &
  TS_CHECK_PIDS+=("$!")
done

TS_CHECK_LOGS+=("$WORK_DIR/logs/package-host.log")
"$REPO_ROOT/ui-foundation/surface/typescript/packages/renderer-web/test/package-host/run.sh" \
  "$FOUNDATION_PACKS/littlepress-web-1.2.0.tgz" >"$WORK_DIR/logs/package-host.log" 2>&1 &
TS_CHECK_PIDS+=("$!")

CHECK_RC=0
for idx in "${!PY_CHECK_PIDS[@]}"; do
  rc=0
  wait "${PY_CHECK_PIDS[$idx]}" || rc=$?
  if [ "$rc" -ne 0 ]; then
    cat "${PY_CHECK_LOGS[$idx]}" >&2
    [ "$CHECK_RC" -ne 0 ] || CHECK_RC=$rc
  fi
done
for idx in "${!TS_CHECK_PIDS[@]}"; do
  rc=0
  wait "${TS_CHECK_PIDS[$idx]}" || rc=$?
  if [ "$rc" -ne 0 ]; then
    cat "${TS_CHECK_LOGS[$idx]}" >&2
    [ "$CHECK_RC" -ne 0 ] || CHECK_RC=$rc
  fi
done
[ "$CHECK_RC" -eq 0 ] || exit "$CHECK_RC"

echo "Package isolation: Python wheel/sdist and TypeScript tarball checks passed."
