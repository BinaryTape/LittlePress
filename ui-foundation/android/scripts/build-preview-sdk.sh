#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
# shellcheck source=./require-sdk.sh
source "$ROOT/scripts/require-sdk.sh"
exec ./gradlew \
  :sdk-export:publishJvmPublicationToPreviewRepository \
  :sdk-export:publishKotlinMultiplatformPublicationToPreviewRepository \
  :sdk-runtime:publishJvmPublicationToPreviewRepository \
  :sdk-runtime:publishKotlinMultiplatformPublicationToPreviewRepository \
  :sdk-renderer-compose:publishJvmPublicationToPreviewRepository \
  :sdk-renderer-compose:publishKotlinMultiplatformPublicationToPreviewRepository \
  --no-daemon "$@"
