#!/usr/bin/env bash
# CI job "android" (runs on Linux): the Android widget sample + SDK tests, and the Compose
# Desktop preview. The Linux container smoke check runs when its Dockerfile/worker/font inputs
# change (CI_COMPOSE_PREVIEW_IMAGE) or on full/local runs (both flags default to "true").
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

PHASE_NAMES=()
PHASE_SECONDS=()
ACTIVE_PHASE=""
ACTIVE_PHASE_START=0
ANDROID_START=$SECONDS

start_phase() {
  ACTIVE_PHASE="$1"
  ACTIVE_PHASE_START=$SECONDS
  if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
    echo "::group::[android] $1"
  else
    echo "[android] $1"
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
  local total=$((SECONDS - ANDROID_START))
  if [ "${#PHASE_NAMES[@]}" -eq 0 ]; then
    return 0
  fi
  echo ""
  echo "Android phase timings:"
  local i
  for i in "${!PHASE_NAMES[@]}"; do
    printf '  %-42s %4ds\n' "${PHASE_NAMES[$i]}" "${PHASE_SECONDS[$i]}"
  done
  printf '  %-42s %4ds\n' "Total of android.sh" "$total"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    {
      echo "### Android phase timings"
      echo ""
      echo "| Phase | Time |"
      echo "| --- | ---: |"
      for i in "${!PHASE_NAMES[@]}"; do
        printf '| %s | %ds |\n' "${PHASE_NAMES[$i]}" "${PHASE_SECONDS[$i]}"
      done
      printf '| **Total of `android.sh`** | **%ds** |\n' "$total"
      echo ""
    } >> "$GITHUB_STEP_SUMMARY"
  fi
}
trap print_phase_summary EXIT

SDK_READY=0
if [ "${CI_FULL:-true}" = "true" ] || [ "${CI_ANDROID:-true}" = "true" ]; then
  start_phase "Android answer JNI and checker"
  (
    cd "$REPO_ROOT/ui-foundation/android"
    # shellcheck source=ui-foundation/android/scripts/require-sdk.sh
    source ./scripts/require-sdk.sh
    "$REPO_ROOT/generation/answer-core/scripts/build-android.sh"
  )
  end_phase

  start_phase "Android SDK and demo Gradle checks"
  (
    cd "$REPO_ROOT/ui-foundation/android"
    # shellcheck source=ui-foundation/android/scripts/require-sdk.sh
    source ./scripts/require-sdk.sh
    ./scripts/build-widget-sample.sh \
      :sdk-export:testAndroidHostTest \
      :sdk-aegis-android:testDebugUnitTest :sdk-aegis-android:assembleRelease \
      :sdk-runtime:jvmTest :sdk-renderer-compose:jvmTest \
      :answer-local:assembleRelease :answer-local:assembleDebugAndroidTest \
      :answer-aegis-check:assembleRelease :answer-aegis-check:assembleDebugAndroidTest \
      :demo-app:assembleDebug :demo-app:testDebugUnitTest
  )
  end_phase
  SDK_READY=1
else
  echo "[android] Android app/SDK inputs unchanged: running Compose preview distribution + Docker image smoke only"
fi

start_phase "Compose Desktop preview check"
COMPOSE_PREVIEW_SDK_READY="$SDK_READY" "$REPO_ROOT/playground/compose-preview/scripts/check-compose-preview.sh"
end_phase

# A local JVM test does not prove that the hosted runtime contains the native library or CJK
# font. Reuse the distribution just built and render through the real Linux runtime image when
# the preview worker, fonts, or Playground Dockerfile changed (or on full/local runs).
if [ "${CI_FULL:-true}" = "true" ] || [ "${CI_COMPOSE_PREVIEW_IMAGE:-true}" = "true" ]; then
  start_phase "Compose preview Docker image smoke"
  "$REPO_ROOT/playground/compose-preview/scripts/check-compose-preview-image.sh"
  end_phase
else
  echo "[android] compose-preview image inputs unchanged: skipping Docker image smoke"
fi
