#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
FOUNDATION_REPOSITORY="$ROOT/ui-foundation/android/build/preview-maven"

# ui-foundation/android applies the Android Gradle plugin (an `android {}` block), so it needs
# ANDROID_HOME just to configure the project -- even for the JVM-only tasks below.
# shellcheck source=../../../ui-foundation/android/scripts/require-sdk.sh
source "$ROOT/ui-foundation/android/scripts/require-sdk.sh"

node "$ROOT/ui-foundation/android/scripts/generate-preview-catalog.mjs" --check
"$ROOT/ui-foundation/android/scripts/build-preview-sdk.sh" :sdk-runtime:jvmTest :sdk-renderer-compose:jvmTest
"$ROOT/playground/compose-preview/gradlew" -p "$ROOT/playground/compose-preview" \
  -PfoundationRepository="$FOUNDATION_REPOSITORY" \
  test installDist --no-daemon
