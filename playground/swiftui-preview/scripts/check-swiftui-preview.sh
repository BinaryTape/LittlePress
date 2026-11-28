#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
[ "$(uname -s)" = Darwin ] || { echo 'SwiftUI preview gate requires macOS'; exit 78; }
node "$ROOT/ui-foundation/android/scripts/generate-preview-catalog.mjs" --check
export CLANG_MODULE_CACHE_PATH="$ROOT/playground/swiftui-preview/build/module-cache"
mkdir -p "$CLANG_MODULE_CACHE_PATH"
swift test --package-path "$ROOT/playground/swiftui-preview" --scratch-path "$ROOT/playground/swiftui-preview/build/tests" \
  -Xcc -fmodules-cache-path="$ROOT/playground/swiftui-preview/build/module-cache"
xcrun swiftc -parse-as-library -module-cache-path "$CLANG_MODULE_CACHE_PATH" \
  "$ROOT/playground/swiftui-preview/Sources/PreviewRequest/PreviewRequest.swift" \
  "$ROOT/playground/swiftui-preview/Sources/CatalystHost/HTTPServer.swift" \
  "$ROOT/playground/swiftui-preview/Tests/WatchdogProbe.swift" -o "$ROOT/playground/swiftui-preview/build/watchdog-probe"
uv run --no-project --python 3.13 python "$ROOT/playground/swiftui-preview/Tests/check_watchdog.py"
xcrun swiftc -module-cache-path "$CLANG_MODULE_CACHE_PATH" \
  "$ROOT/playground/swiftui-preview/Tests/check_flight_snapshot.swift" -o "$ROOT/playground/swiftui-preview/build/check-flight-snapshot"
"$ROOT/ui-foundation/ios/build-preview-sdk.sh"
# One Catalyst artifact: LittlePressSwiftUI includes the built-in Atlas compositions, whose contract
# tests run with the package's `swift test`.
export FOUNDATION_PREVIEW_SDK="$ROOT/ui-foundation/ios/build/preview-sdk"
"$ROOT/playground/swiftui-preview/build.sh"
