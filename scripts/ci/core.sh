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

PHASE_NAMES=()
PHASE_SECONDS=()
ACTIVE_PHASE=""
ACTIVE_PHASE_START=0
CORE_START=$SECONDS

start_phase() {
  ACTIVE_PHASE="$1"
  ACTIVE_PHASE_START=$SECONDS
  if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
    echo "::group::[core] $1"
  else
    echo "[core] $1"
  fi
}

end_phase() {
  local elapsed=$((SECONDS - ACTIVE_PHASE_START))
  PHASE_NAMES+=("$ACTIVE_PHASE")
  PHASE_SECONDS+=("$elapsed")
  ACTIVE_PHASE=""
  if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
    echo "::endgroup::"
  fi
}

print_phase_summary() {
  if [ -n "$ACTIVE_PHASE" ]; then
    PHASE_NAMES+=("$ACTIVE_PHASE (unfinished)")
    PHASE_SECONDS+=("$((SECONDS - ACTIVE_PHASE_START))")
    ACTIVE_PHASE=""
    if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
      echo "::endgroup::"
    fi
  fi
  local total=$((SECONDS - CORE_START))
  if [ "${#PHASE_NAMES[@]}" -eq 0 ]; then
    return 0
  fi
  echo ""
  echo "Core phase timings:"
  local i
  for i in "${!PHASE_NAMES[@]}"; do
    printf '  %-42s %4ds\n' "${PHASE_NAMES[$i]}" "${PHASE_SECONDS[$i]}"
  done
  printf '  %-42s %4ds\n' "Total of core.sh" "$total"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    {
      echo "### Core phase timings"
      echo ""
      echo "| Phase | Time |"
      echo "| --- | ---: |"
      for i in "${!PHASE_NAMES[@]}"; do
        printf '| %s | %ds |\n' "${PHASE_NAMES[$i]}" "${PHASE_SECONDS[$i]}"
      done
      printf '| **Total of `core.sh`** | **%ds** |\n' "$total"
      echo ""
    } >> "$GITHUB_STEP_SUMMARY"
  fi
}
trap print_phase_summary EXIT

if command -v rustup >/dev/null 2>&1; then
  TOOLCHAIN_BIN="$(dirname "$(cd "$REPO_ROOT/generation/answer-core" && rustup which cargo)")"
  export PATH="$TOOLCHAIN_BIN:$PATH"
fi

PYTHON_BIN=$(uv python find "$(cat "$REPO_ROOT/.python-version")")

start_phase "doctor, boundaries, and doc paths"
"$SCRIPT_DIR/doctor.sh"
"$PYTHON_BIN" "$SCRIPT_DIR/release/set-version.py" --check
"$PYTHON_BIN" "$SCRIPT_DIR/ci/check-repo-boundaries.py"
"$PYTHON_BIN" "$SCRIPT_DIR/ci/check-doc-paths.py"
end_phase

if wants "$RUN_SCRIPTS"; then
  start_phase "scripts/ci/tests"
  # Sync server/api once with a fresh answer-core wheel so downstream venvs in this same
  # core.sh run (generation, cloud) reuse it from uv's cache instead of compiling PyO3 twice.
  SERVER_CORE_STAMP="$REPO_ROOT/server/api/.venv/.littlepress-answer-core.stamp"
  RUSTC_VERSION="$(cd "$REPO_ROOT/generation/answer-core" && rustc --version)"
  SERVER_EXT="$(find "$REPO_ROOT/server/api/.venv" -path '*/site-packages/littlepress_answer_core*' -type f \( -name '*.so' -o -name '*.pyd' \) -print -quit 2>/dev/null || true)"
  if [ -n "$SERVER_EXT" ] && "$PYTHON_BIN" "$SCRIPT_DIR/ci/check-build-stamp.py" check --stamp "$SERVER_CORE_STAMP" \
    --input "$REPO_ROOT/generation/answer-core/crates" \
    --input "$REPO_ROOT/generation/answer-core/Cargo.toml" \
    --input "$REPO_ROOT/generation/answer-core/Cargo.lock" \
    --input "$REPO_ROOT/generation/answer-core/pyproject.toml" \
    --input "$REPO_ROOT/generation/answer-core/rust-toolchain.toml" \
    --extra-key "$RUSTC_VERSION" \
    --output "$SERVER_EXT"; then
    uv sync --directory "$REPO_ROOT/server/api" --frozen
  else
    uv sync --directory "$REPO_ROOT/server/api" --frozen --reinstall-package littlepress-answer-core
    SERVER_EXT="$(find "$REPO_ROOT/server/api/.venv" -path '*/site-packages/littlepress_answer_core*' -type f \( -name '*.so' -o -name '*.pyd' \) -print -quit 2>/dev/null || true)"
    if [ -n "$SERVER_EXT" ]; then
      "$PYTHON_BIN" "$SCRIPT_DIR/ci/check-build-stamp.py" write --stamp "$SERVER_CORE_STAMP" \
        --input "$REPO_ROOT/generation/answer-core/crates" \
        --input "$REPO_ROOT/generation/answer-core/Cargo.toml" \
        --input "$REPO_ROOT/generation/answer-core/Cargo.lock" \
        --input "$REPO_ROOT/generation/answer-core/pyproject.toml" \
        --input "$REPO_ROOT/generation/answer-core/rust-toolchain.toml" \
        --extra-key "$RUSTC_VERSION" \
        --output "$SERVER_EXT" || true
    fi
    export LITTLEPRESS_ANSWER_CORE_REINSTALLED=1
  fi
  PYTHONDONTWRITEBYTECODE=1 uv run --directory "$REPO_ROOT/server/api" --no-sync pytest \
    -o "cache_dir=$REPO_ROOT/tmp/pytest-cache/repo-boundaries" \
    ../../scripts/ci/tests
  end_phase
fi

if wants "$RUN_DEPS"; then
  start_phase "dependency age checks"
  age_pids=()
  for age_script in \
    check-web-package-age.py \
    check-python-package-age.py \
    check-android-package-age.py; do
    "$PYTHON_BIN" "$SCRIPT_DIR/ci/$age_script" &
    age_pids+=("$!")
  done
  age_failed=0
  for pid in "${age_pids[@]}"; do
    if ! wait "$pid"; then
      age_failed=1
    fi
  done
  [ "$age_failed" -eq 0 ]
  end_phase
fi

if wants "$RUN_FOUNDATION" || wants "$RUN_ATLAS" || wants "$RUN_PLAYGROUND" || wants "$RUN_ANDROID" || wants "$RUN_APPLE"; then
  # Widget preset + preview-catalog + mobile fixture freshness: pure Python/Node, so it runs once
  # here on Linux instead of on the expensive native "android"/"apple" runners, and mobile-only
  # changes verify these directly without cascading through all backend/web suites.
  start_phase "preset + preview-catalog freshness"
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
  end_phase
fi

# Foundation's TypeScript dist is a link dependency of atlas/generation/harness/playground.
# When foundation itself did not change, build its TS packages only if a downstream consumer runs.
if wants "$RUN_FOUNDATION"; then
  start_phase "ui-foundation/surface"
  "$REPO_ROOT/ui-foundation/surface/scripts/check.sh"
  export LITTLEPRESS_REUSE_BUILT=1
  end_phase
elif wants "$RUN_ATLAS" || wants "$RUN_GENERATION" || wants "$RUN_HARNESS" || wants "$RUN_CLOUD" || wants "$RUN_PLAYGROUND"; then
  start_phase "ui-foundation TS build (foundation unchanged)"
  (cd "$REPO_ROOT/ui-foundation/surface/typescript" && CI=true corepack pnpm install --frozen-lockfile && corepack pnpm build)
  export LITTLEPRESS_REUSE_BUILT=1
  end_phase
elif wants "$RUN_ANDROID" || wants "$RUN_APPLE"; then
  start_phase "ui-foundation aegis TS build"
  # The recorded LP-MDX program needs only the installed checker and these linked packages.
  (cd "$REPO_ROOT/ui-foundation/surface/typescript" && CI=true corepack pnpm install --frozen-lockfile &&
    corepack pnpm --filter '@littlepress/aegis...' build)
  end_phase
fi

# The demo apps' Answer recordings and Report documents. The recordings are the Playground's
# samples run through the answer compiler (generation, on Foundation and Atlas) and the Python
# SDK's AnswerStream (integrations), so a change to any of those, to the Playground's
# samples and presets, or to an app that packages them checks the files again.
if wants "$RUN_FOUNDATION" || wants "$RUN_ATLAS" || wants "$RUN_GENERATION" || wants "$RUN_HARNESS" \
  || wants "$RUN_PLAYGROUND" || wants "$RUN_ANDROID" || wants "$RUN_APPLE"; then
  start_phase "demo app sample freshness"
  "$REPO_ROOT/generation/aegis-check/scripts/build.sh"
  uv run --directory "$REPO_ROOT/generation" --frozen --with-editable ../integrations/python \
    python ../playground/scripts/export-demo-samples.py --check
  end_phase
fi

if wants "$RUN_ATLAS" || wants "$RUN_FOUNDATION"; then
  start_phase "atlas"
  "$REPO_ROOT/atlas/scripts/check.sh"
  end_phase
fi

if wants "$RUN_GENERATION" || wants "$RUN_ATLAS" || wants "$RUN_FOUNDATION"; then
  start_phase "generation"
  "$REPO_ROOT/generation/scripts/check.sh"
  end_phase
fi

# Same condition as the m3 integration below: that flow runs integrations/typescript/dist,
# which only this check builds. The slow 2x PyPI wheel resolution matrix runs when harness/deps
# changed (or on full runs); upstream cascades still run full harness TS + Python checks.
if wants "$RUN_HARNESS" || wants "$RUN_CLOUD" || wants "$RUN_GENERATION" || wants "$RUN_ATLAS" || wants "$RUN_FOUNDATION"; then
  start_phase "integrations"
  if wants "$RUN_HARNESS" || wants "$RUN_DEPS"; then
    HARNESS_WHEEL_MATRIX=true "$REPO_ROOT/integrations/scripts/check.sh"
  else
    HARNESS_WHEEL_MATRIX=false "$REPO_ROOT/integrations/scripts/check.sh"
  fi
  end_phase
fi

# Full Cloud checks (API checks plus the on-prem installer tests) run when server or
# dependency manifests change, or on full runs. Upstream-only cascades run the API checks only.
if wants "$RUN_CLOUD" || wants "$RUN_GENERATION" || wants "$RUN_ATLAS" || wants "$RUN_FOUNDATION"; then
  start_phase "cloud"
  if wants "$RUN_CLOUD" || wants "$RUN_DEPS"; then
    CI_CLOUD_FULL=true "$SCRIPT_DIR/ci/cloud.sh"
  else
    CI_CLOUD_FULL=false "$SCRIPT_DIR/ci/cloud.sh"
  fi
  end_phase
fi

# The public website is its own workspace. Its only code dependency is the complete Foundation
# Web renderer tarball, and its check builds that exact tarball before the frozen install.
if wants "$RUN_WEBSITE"; then
  start_phase "website"
  "$REPO_ROOT/website/scripts/check.sh"
  end_phase
fi

if wants "$RUN_PLAYGROUND" || wants "$RUN_GENERATION" || wants "$RUN_ATLAS" || wants "$RUN_FOUNDATION"; then
  start_phase "playground"
  "$REPO_ROOT/playground/scripts/check.sh"
  end_phase
fi

if wants "$RUN_HARNESS" || wants "$RUN_CLOUD" || wants "$RUN_GENERATION" || wants "$RUN_ATLAS" || wants "$RUN_FOUNDATION"; then
  start_phase "m3 integration"
  "$SCRIPT_DIR/ci/check-m3-integration.sh"
  end_phase
fi

# Packaging leaks (a `workspace:`/`link:`/`file:` dependency, a file missing from a wheel) come
# from manifest changes, so a normal source change skips this ~35s build-and-install step; the
# weekly full run still catches a source change that drops a file from a package.
if wants "$RUN_DEPS"; then
  start_phase "package isolation"
  "$SCRIPT_DIR/ci/check-package-isolation.sh"
  end_phase
fi
