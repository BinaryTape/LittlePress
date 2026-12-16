#!/usr/bin/env bash
set -euo pipefail
ANDROID_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPO_ROOT="$(cd "$ANDROID_ROOT/../.." && pwd)"
# shellcheck source=./require-sdk.sh
source "$ANDROID_ROOT/scripts/require-sdk.sh"

# Export only owner-generated A2UI snapshots; this never calls a model. scripts/ci/core.sh also
# runs this same check (Linux, once, independent of the Android SDK) so it still fires on a PR
# that touches only Compose paths; keeping the copy here too means this script stays
# correct as a standalone local command (see ui-foundation/android/README.md), not only inside CI.
uv run --directory "$REPO_ROOT/playground/service" python scripts/export_widget_presets.py \
  --output "$ANDROID_ROOT/demo-app/src/main/assets/presets" --check

# Publish the one renderer artifact (Foundation primitives and the built-in Atlas compositions)
# for every Android-host target, so the sample's own build also proves the deliverable assembles.
foundation_tasks=()
for module in sdk-export sdk-runtime sdk-renderer-compose; do
  for target in KotlinMultiplatform Android Jvm; do
    foundation_tasks+=(":$module:publish${target}PublicationToPreviewRepository")
  done
done

if [ "$#" -eq 0 ]; then
  set -- :demo-app:assembleDebug
fi
daemon_args=()
if [ "${CI:-}" = "true" ]; then
  daemon_args=(--no-daemon)
fi
exec "$ANDROID_ROOT/gradlew" -p "$ANDROID_ROOT" "${foundation_tasks[@]}" "$@" ${daemon_args[@]+"${daemon_args[@]}"}
