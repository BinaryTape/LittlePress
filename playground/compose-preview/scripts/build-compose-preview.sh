#!/usr/bin/env bash
# Incremental build of the Compose preview worker for local development (`scripts/dev.sh`).
# Skips Gradle when no Android SDK or compose-preview input has changed since the last build.
# Pass `--force` to rebuild unconditionally.
set -euo pipefail

FORCE=0
if [ "${1:-}" = "--force" ]; then
  FORCE=1
  shift
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
TOOLS_PYTHON="$(uv python find "$(cat "$ROOT/.python-version")")"
STAMP_TOOL="$ROOT/scripts/ci/check-build-stamp.py"
FOUNDATION_REPOSITORY="$ROOT/ui-foundation/android/build/preview-maven"
INSTALL_DIR="$ROOT/playground/compose-preview/build/install/compose-preview"
STAMP_FILE="$ROOT/playground/compose-preview/build/.littlepress-compose-preview.stamp"

# shellcheck source=../../../ui-foundation/android/scripts/require-sdk.sh
source "$ROOT/ui-foundation/android/scripts/require-sdk.sh"

JAVA_KEY="$(java -version 2>&1 | head -n 1 || true)"
STAMP_ARGS=(
  --input "$ROOT/VERSION"
  --input "$ROOT/LICENSE"
  --input "$ROOT/NOTICE"
  --input "$ROOT/ui-foundation/android/settings.gradle.kts"
  --input "$ROOT/ui-foundation/android/build.gradle.kts"
  --input "$ROOT/ui-foundation/android/gradle.properties"
  --input "$ROOT/ui-foundation/android/gradle"
  --input "$ROOT/ui-foundation/android/sdk-export/build.gradle.kts"
  --input "$ROOT/ui-foundation/android/sdk-export/src"
  --input "$ROOT/ui-foundation/android/sdk-runtime/build.gradle.kts"
  --input "$ROOT/ui-foundation/android/sdk-runtime/src"
  --input "$ROOT/ui-foundation/android/sdk-renderer-compose/build.gradle.kts"
  --input "$ROOT/ui-foundation/android/sdk-renderer-compose/NOTICE"
  --input "$ROOT/ui-foundation/android/sdk-renderer-compose/LUCIDE-LICENSE.txt"
  --input "$ROOT/ui-foundation/android/sdk-renderer-compose/src"
  --input "$ROOT/playground/compose-preview/settings.gradle.kts"
  --input "$ROOT/playground/compose-preview/build.gradle.kts"
  --input "$ROOT/playground/compose-preview/gradle.properties"
  --input "$ROOT/playground/compose-preview/gradle.lockfile"
  --input "$ROOT/playground/compose-preview/gradle"
  --input "$ROOT/playground/compose-preview/src"
  --input "$ROOT/playground/compose-preview/scripts/build-compose-preview.sh"
  --extra-key "$JAVA_KEY"
  --output "$INSTALL_DIR/bin/compose-preview"
  --output "$INSTALL_DIR/lib"
)

if [ "$FORCE" = 0 ] && "$TOOLS_PYTHON" "$STAMP_TOOL" check --stamp "$STAMP_FILE" "${STAMP_ARGS[@]}"; then
  printf '[compose-preview] build is up to date.\n'
  exit 0
fi

INPUT_DIGEST="$("$TOOLS_PYTHON" "$STAMP_TOOL" hash-inputs "${STAMP_ARGS[@]}")"

GRADLE_DAEMON_FLAG=()
if [ "${CI:-}" = "true" ]; then
  GRADLE_DAEMON_FLAG=(--no-daemon)
fi

"$ROOT/ui-foundation/android/gradlew" -p "$ROOT/ui-foundation/android" \
  :sdk-export:publishJvmPublicationToPreviewRepository \
  :sdk-export:publishKotlinMultiplatformPublicationToPreviewRepository \
  :sdk-runtime:publishJvmPublicationToPreviewRepository \
  :sdk-runtime:publishKotlinMultiplatformPublicationToPreviewRepository \
  :sdk-renderer-compose:publishJvmPublicationToPreviewRepository \
  :sdk-renderer-compose:publishKotlinMultiplatformPublicationToPreviewRepository \
  ${GRADLE_DAEMON_FLAG[@]+"${GRADLE_DAEMON_FLAG[@]}"}
"$ROOT/playground/compose-preview/gradlew" -p "$ROOT/playground/compose-preview" \
  -PfoundationRepository="$FOUNDATION_REPOSITORY" \
  installDist ${GRADLE_DAEMON_FLAG[@]+"${GRADLE_DAEMON_FLAG[@]}"}

"$TOOLS_PYTHON" "$STAMP_TOOL" write --stamp "$STAMP_FILE" --input-digest "$INPUT_DIGEST" "${STAMP_ARGS[@]}"
