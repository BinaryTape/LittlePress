#!/usr/bin/env bash
# CI job "android" (runs on Linux): the Android widget sample + SDK tests, and the Compose
# Desktop preview. The Linux container smoke check runs when its Dockerfile/worker/font inputs
# change (CI_COMPOSE_PREVIEW_IMAGE) or on full/local runs (both flags default to "true").
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

if [ "${CI_FULL:-true}" = "true" ] || [ "${CI_ANDROID:-true}" = "true" ]; then
  (
    cd "$REPO_ROOT/ui-foundation/android"
    # shellcheck source=ui-foundation/android/scripts/require-sdk.sh
    source ./scripts/require-sdk.sh
    "$REPO_ROOT/generation/answer-core/scripts/build-android.sh"
    ./scripts/build-widget-sample.sh \
      :sdk-export:testAndroidHostTest \
      :sdk-aegis-android:testDebugUnitTest :sdk-aegis-android:assembleRelease \
      :sdk-runtime:jvmTest :sdk-renderer-compose:jvmTest \
      :answer-local:assembleRelease :answer-local:assembleDebugAndroidTest \
      :answer-aegis-check:assembleRelease :answer-aegis-check:assembleDebugAndroidTest \
      :demo-app:assembleDebug :demo-app:testDebugUnitTest
  )
else
  echo "[android] Android app/SDK inputs unchanged: running Compose preview distribution + Docker image smoke only"
fi

"$REPO_ROOT/playground/compose-preview/scripts/check-compose-preview.sh"
# A local JVM test does not prove that the hosted runtime contains the native library or CJK
# font. Reuse the distribution just built and render through the real Linux runtime image when
# the preview worker, fonts, or Playground Dockerfile changed (or on full/local runs).
if [ "${CI_FULL:-true}" = "true" ] || [ "${CI_COMPOSE_PREVIEW_IMAGE:-true}" = "true" ]; then
  "$REPO_ROOT/playground/compose-preview/scripts/check-compose-preview-image.sh"
else
  echo "[android] compose-preview image inputs unchanged: skipping Docker image smoke"
fi
