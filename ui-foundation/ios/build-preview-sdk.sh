#!/bin/bash
set -euo pipefail
IOS_ROOT="$(cd "$(dirname "$0")" && pwd)"
RELEASE_VERSION="$(cat "$IOS_ROOT/../../VERSION")"
SDK_OUTPUT="$IOS_ROOT/build/preview-sdk"
SDK_SOURCES="$IOS_ROOT/LittlePressSDK/Sources"
SDK_PATH="$(xcrun --sdk macosx --show-sdk-path)"
SDK_TARGET="arm64-apple-ios18.0-macabi"
# The Apple CI job builds this SDK in a step of its own, or restores it from a cache keyed on the SDK
# sources, this script, VERSION, the Swift compiler and the macOS SDK, then sets
# PREVIEW_SDK_PREBUILT=true so later calls reuse it. The optimized build took 200-600 s there.
if [ "${PREVIEW_SDK_PREBUILT:-}" = true ] \
  && (cd "$SDK_OUTPUT" 2>/dev/null && shasum -a 256 -c SHA256SUMS >/dev/null 2>&1); then
  echo "Reusing the prebuilt $SDK_OUTPUT"
  exit 0
fi
mkdir -p "$SDK_OUTPUT/module-cache"
compile_module() {
  local module="$1"
  local source_directory="$2"
  local sources=()
  while IFS= read -r source; do sources+=("$source"); done < <(find "$SDK_SOURCES/$source_directory" -name '*.swift' -type f | sort)
  xcrun swiftc -target "$SDK_TARGET" -sdk "$SDK_PATH" -O -D LITTLEPRESS_CATALYST_PREVIEW \
    -F "$SDK_PATH/System/iOSSupport/System/Library/Frameworks" -I "$SDK_PATH/System/iOSSupport/usr/include" \
    -module-cache-path "$SDK_OUTPUT/module-cache" -I "$SDK_OUTPUT" -L "$SDK_OUTPUT" \
    -emit-library -static -emit-module -module-name "$module" \
    -emit-module-path "$SDK_OUTPUT/$module.swiftmodule" \
    "${sources[@]}" -o "$SDK_OUTPUT/lib$module.a"
}
compile_module LittlePressContracts LittlePressSurfaceSpec
compile_module LittlePressSwiftUI LittlePressSwiftUI
# The decoder remains the pin authority; changing its check updates the built metadata.
SCHEMA_COMMIT="$(sed -n 's/.*protocolPin\["schema_commit"\].*== "\([a-f0-9]*\)".*/\1/p' "$SDK_SOURCES/LittlePressSurfaceSpec/Public/A2uiSurfaceState.swift")"
[[ "$SCHEMA_COMMIT" =~ ^[a-f0-9]{40}$ ]] || { echo 'Cannot resolve decoder protocol pin' >&2; exit 1; }
cat > "$SDK_OUTPUT/module.json" <<EOF_METADATA
{
  "name": "LittlePressSwiftUI",
  "version": "$RELEASE_VERSION",
  "owner": "ui-foundation",
  "api": "foundation.renderer-swiftui",
  "target": "$SDK_TARGET",
  "a2ui_schema_commit": "$SCHEMA_COMMIT",
  "products": ["LittlePressContracts", "LittlePressSwiftUI"],
  "distribution": "private-local-static-library"
}
EOF_METADATA
# Relative names allow consumers to verify an artifact directory after relocation.
(
  cd "$SDK_OUTPUT"
  shasum -a 256 module.json libLittlePressContracts.a libLittlePressSwiftUI.a \
    LittlePressContracts.swiftmodule LittlePressSwiftUI.swiftmodule
) > "$SDK_OUTPUT/SHA256SUMS"
