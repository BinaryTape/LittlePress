#!/usr/bin/env bash
# CI job "core" (runs on Linux): doctor checks, repo boundaries, every Python/TypeScript
# module's own check.sh, the m3 deterministic integration flow, and cross-package isolation.
#
# Each module section below can be skipped with an env var the GitHub Actions "changes" job
# sets from dorny/paths-filter (see .github/ci-paths.yml and .github/workflows/checks.yml).
# Every flag defaults to "true", so running this script directly -- locally, or from
# scripts/ci/check.sh -- always runs everything, in the same order as before this file existed.
set -euo pipefail

# Xcode 26's `strip` can leave the answer-core extension's LINKEDIT string pool misaligned, which
# dyld rejects; macOS linkers leave DWARF out anyway, so skip the release strip step there (as
# scripts/bootstrap.sh does) whenever this script rebuilds the extension.
if [[ "$(uname -s)" == "Darwin" ]]; then
  export CARGO_PROFILE_RELEASE_STRIP=none
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

RUN_FULL="${CI_FULL:-true}"
RUN_SCRIPTS="${CI_SCRIPTS:-true}"
RUN_FOUNDATION="${CI_FOUNDATION:-true}"
RUN_ATLAS="${CI_ATLAS:-true}"
RUN_GENERATION="${CI_GENERATION:-true}"
RUN_HARNESS="${CI_HARNESS:-true}"
RUN_CLOUD="${CI_CLOUD:-true}"
RUN_WEBSITE="${CI_WEBSITE:-true}"
RUN_PLAYGROUND="${CI_PLAYGROUND:-true}"
RUN_DEPS="${CI_DEPS:-true}"
RUN_ANDROID="${CI_ANDROID:-true}"
RUN_APPLE="${CI_APPLE:-true}"

# wants <flag> -- true if a full run was requested, or if the specific path-filter flag fired.
wants() {
  [ "$RUN_FULL" = "true" ] || [ "$1" = "true" ]
}

PYTHON_BIN=$(uv python find "$(cat "$REPO_ROOT/.python-version")")

"$SCRIPT_DIR/doctor.sh"
"$PYTHON_BIN" "$SCRIPT_DIR/release/set-version.py" --check
"$PYTHON_BIN" "$SCRIPT_DIR/ci/check-repo-boundaries.py"
"$PYTHON_BIN" "$SCRIPT_DIR/ci/check-doc-paths.py"

if wants "$RUN_SCRIPTS"; then
  PYTHONDONTWRITEBYTECODE=1 uv run --directory "$REPO_ROOT/server/api" pytest \
    -o "cache_dir=$REPO_ROOT/tmp/pytest-cache/repo-boundaries" \
    ../../scripts/ci/tests
fi

if wants "$RUN_DEPS"; then
  "$PYTHON_BIN" "$SCRIPT_DIR/ci/check-web-package-age.py"
  "$PYTHON_BIN" "$SCRIPT_DIR/ci/check-python-package-age.py"
  "$PYTHON_BIN" "$SCRIPT_DIR/ci/check-android-package-age.py"
fi

if wants "$RUN_FOUNDATION" || wants "$RUN_ATLAS" || wants "$RUN_PLAYGROUND" || wants "$RUN_ANDROID" || wants "$RUN_APPLE"; then
  # Widget preset + preview-catalog + mobile fixture freshness: pure Python/Node, so it runs once
  # here on Linux instead of on the expensive native "android"/"apple" runners, and mobile-only
  # changes verify these directly without cascading through all backend/web suites.
  echo "[core] preset + preview-catalog freshness"
  uv run --directory "$REPO_ROOT/playground/service" python scripts/export_widget_presets.py \
    --output "$REPO_ROOT/ui-foundation/android/demo-app/src/main/assets/presets" --check
  uv run --directory "$REPO_ROOT/playground/service" python scripts/export_widget_presets.py \
    --output "$REPO_ROOT/ui-foundation/ios/DemoApp/Resources/presets" --check
  # The iOS Simulator cannot read the checkout, so the SDK tests that check every preset read this copy.
  uv run --directory "$REPO_ROOT/playground/service" python scripts/export_widget_presets.py \
    --output "$REPO_ROOT/ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/Fixtures/presets" --check
  node "$REPO_ROOT/ui-foundation/android/scripts/generate-preview-catalog.mjs" --check
  node "$REPO_ROOT/ui-foundation/android/scripts/generate-native-themes.mjs" --check
  if ! wants "$RUN_FOUNDATION" && { wants "$RUN_ANDROID" || wants "$RUN_APPLE"; }; then
    uv run --directory "$REPO_ROOT/ui-foundation/surface/python" --frozen python ../scripts/sync-mobile-test-fixtures.py --check
  fi
fi

# Foundation's TypeScript dist is a link dependency of atlas/generation/harness/playground.
# When foundation itself did not change, build its TS packages only if a downstream consumer runs.
if wants "$RUN_FOUNDATION"; then
  "$REPO_ROOT/ui-foundation/surface/scripts/check.sh"
elif wants "$RUN_ATLAS" || wants "$RUN_GENERATION" || wants "$RUN_HARNESS" || wants "$RUN_CLOUD" || wants "$RUN_PLAYGROUND"; then
  echo "[core] foundation unchanged: building its TypeScript packages only"
  (cd "$REPO_ROOT/ui-foundation/surface/typescript" && CI=true corepack pnpm install --frozen-lockfile && corepack pnpm build)
elif wants "$RUN_ANDROID" || wants "$RUN_APPLE"; then
  # The recorded LP-MDX program needs only the installed checker and these linked packages.
  (cd "$REPO_ROOT/ui-foundation/surface/typescript" && CI=true corepack pnpm install --frozen-lockfile &&
    corepack pnpm --filter '@littlepress/aegis...' build)
fi

# The demo apps' Answer recordings and Report documents. The recordings are the Playground's
# samples run through the answer compiler (generation, on Foundation and Atlas) and the Python
# SDK's AnswerStream (integrations), so a change to any of those, to the Playground's
# samples and presets, or to an app that packages them checks the files again.
if wants "$RUN_FOUNDATION" || wants "$RUN_ATLAS" || wants "$RUN_GENERATION" || wants "$RUN_HARNESS" \
  || wants "$RUN_PLAYGROUND" || wants "$RUN_ANDROID" || wants "$RUN_APPLE"; then
  echo "[core] demo app sample freshness"
  "$REPO_ROOT/generation/aegis-check/scripts/build.sh"
  uv run --directory "$REPO_ROOT/generation" --frozen --with-editable ../integrations/python \
    python ../playground/scripts/export-demo-samples.py --check
fi

if wants "$RUN_ATLAS" || wants "$RUN_FOUNDATION"; then
  "$REPO_ROOT/atlas/scripts/check.sh"
fi

if wants "$RUN_GENERATION" || wants "$RUN_ATLAS" || wants "$RUN_FOUNDATION"; then
  "$REPO_ROOT/generation/scripts/check.sh"
fi

# Same condition as the m3 integration below: that flow runs integrations/typescript/dist,
# which only this check builds. The slow 2x PyPI wheel resolution matrix runs when harness/deps
# changed (or on full runs); upstream cascades still run full harness TS + Python checks.
if wants "$RUN_HARNESS" || wants "$RUN_CLOUD" || wants "$RUN_GENERATION" || wants "$RUN_ATLAS" || wants "$RUN_FOUNDATION"; then
  if wants "$RUN_HARNESS" || wants "$RUN_DEPS"; then
    HARNESS_WHEEL_MATRIX=true "$REPO_ROOT/integrations/scripts/check.sh"
  else
    HARNESS_WHEEL_MATRIX=false "$REPO_ROOT/integrations/scripts/check.sh"
  fi
fi

# Full Cloud checks (API checks plus the on-prem installer tests) run when server or
# dependency manifests change, or on full runs. Upstream-only cascades run the API checks only.
if wants "$RUN_CLOUD" || wants "$RUN_GENERATION" || wants "$RUN_ATLAS" || wants "$RUN_FOUNDATION"; then
  if wants "$RUN_CLOUD" || wants "$RUN_DEPS"; then
    CI_CLOUD_FULL=true "$SCRIPT_DIR/ci/cloud.sh"
  else
    CI_CLOUD_FULL=false "$SCRIPT_DIR/ci/cloud.sh"
  fi
fi

# The public website is its own workspace. Its only code dependency is the complete Foundation
# Web renderer tarball, and its check builds that exact tarball before the frozen install.
if wants "$RUN_WEBSITE"; then
  "$REPO_ROOT/website/scripts/check.sh"
fi

if wants "$RUN_PLAYGROUND" || wants "$RUN_GENERATION" || wants "$RUN_ATLAS" || wants "$RUN_FOUNDATION"; then
  "$REPO_ROOT/playground/scripts/check.sh"
fi

if wants "$RUN_HARNESS" || wants "$RUN_CLOUD" || wants "$RUN_GENERATION" || wants "$RUN_ATLAS" || wants "$RUN_FOUNDATION"; then
  "$SCRIPT_DIR/ci/check-m3-integration.sh"
fi

# Packaging leaks (a `workspace:`/`link:`/`file:` dependency, a file missing from a wheel) come
# from manifest changes, so a normal source change skips this ~35s build-and-install step; the
# weekly full run still catches a source change that drops a file from a package.
if wants "$RUN_DEPS"; then
  "$SCRIPT_DIR/ci/check-package-isolation.sh"
fi
