#!/usr/bin/env bash
# Incremental build of the Mac Catalyst SwiftUI preview worker for local development (`scripts/dev.sh`).
# Reuses ui-foundation/ios/build/preview-sdk and the built .app when their inputs and toolchain match.
# Pass `--force` to rebuild unconditionally.
set -euo pipefail

FORCE=0
if [ "${1:-}" = "--force" ]; then
  FORCE=1
  shift
fi

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
[ "$(uname -s)" = Darwin ] || { echo 'SwiftUI preview build requires macOS' >&2; exit 78; }

TOOLS_PYTHON="$(uv python find "$(cat "$ROOT/.python-version")")"
STAMP_TOOL="$ROOT/scripts/ci/check-build-stamp.py"
SDK_OUTPUT="$ROOT/ui-foundation/ios/build/preview-sdk"
SDK_STAMP="$SDK_OUTPUT/.littlepress-preview-sdk.stamp"
APP_OUTPUT="$ROOT/playground/swiftui-preview/build"
APP_STAMP="$APP_OUTPUT/.littlepress-swiftui-preview.stamp"
TOOLCHAIN_KEY="$(xcrun swiftc --version | head -n 1)|$(xcrun --sdk macosx --show-sdk-version)"

SDK_STAMP_ARGS=(
  --input "$ROOT/VERSION"
  --input "$ROOT/ui-foundation/ios/LittlePressSDK/Sources"
  --input "$ROOT/ui-foundation/ios/build-preview-sdk.sh"
  --extra-key "$TOOLCHAIN_KEY"
  --output "$SDK_OUTPUT/SHA256SUMS"
  --output "$SDK_OUTPUT/module.json"
  --output "$SDK_OUTPUT/libLittlePressContracts.a"
  --output "$SDK_OUTPUT/libLittlePressSwiftUI.a"
  --output "$SDK_OUTPUT/LittlePressContracts.swiftmodule"
  --output "$SDK_OUTPUT/LittlePressSwiftUI.swiftmodule"
)

if [ "$FORCE" = 0 ] \
  && "$TOOLS_PYTHON" "$STAMP_TOOL" check --stamp "$SDK_STAMP" "${SDK_STAMP_ARGS[@]}" \
  && (cd "$SDK_OUTPUT" && shasum -a 256 -c SHA256SUMS >/dev/null 2>&1); then
  printf '[swiftui-preview] preview-sdk is up to date.\n'
else
  SDK_DIGEST="$("$TOOLS_PYTHON" "$STAMP_TOOL" hash-inputs "${SDK_STAMP_ARGS[@]}")"
  "$ROOT/ui-foundation/ios/build-preview-sdk.sh"
  "$TOOLS_PYTHON" "$STAMP_TOOL" write --stamp "$SDK_STAMP" --input-digest "$SDK_DIGEST" "${SDK_STAMP_ARGS[@]}"
fi

APP_STAMP_ARGS=(
  --input "$ROOT/VERSION"
  --input "$ROOT/playground/swiftui-preview/Sources"
  --input "$ROOT/playground/swiftui-preview/build.sh"
  --input "$SDK_OUTPUT/SHA256SUMS"
  --extra-key "$TOOLCHAIN_KEY"
  --output "$APP_OUTPUT/LittlePressSwiftUIPreview.app/Contents/MacOS/LittlePressSwiftUIPreview"
  --output "$APP_OUTPUT/LittlePressSwiftUIPreview.app/Contents/Info.plist"
  --output "$APP_OUTPUT/launch-hidden"
)

if [ "$FORCE" = 0 ] && "$TOOLS_PYTHON" "$STAMP_TOOL" check --stamp "$APP_STAMP" "${APP_STAMP_ARGS[@]}"; then
  printf '[swiftui-preview] app bundle is up to date.\n'
  exit 0
fi

APP_DIGEST="$("$TOOLS_PYTHON" "$STAMP_TOOL" hash-inputs "${APP_STAMP_ARGS[@]}")"
export FOUNDATION_PREVIEW_SDK="$SDK_OUTPUT"
"$ROOT/playground/swiftui-preview/build.sh"
"$TOOLS_PYTHON" "$STAMP_TOOL" write --stamp "$APP_STAMP" --input-digest "$APP_DIGEST" "${APP_STAMP_ARGS[@]}"
