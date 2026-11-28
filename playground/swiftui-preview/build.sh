#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
RELEASE_VERSION="$(cat "$ROOT/../../VERSION")"
: "${FOUNDATION_PREVIEW_SDK:?Pass the owner-built LittlePressSwiftUI artifact directory (ui-foundation/ios/build-preview-sdk.sh)}"
[ "$(uname -s)" = Darwin ] || { echo 'Mac Catalyst preview requires macOS' >&2; exit 78; }
# One renderer artifact: LittlePressSwiftUI already contains the built-in Atlas compositions.
(cd "$FOUNDATION_PREVIEW_SDK" && shasum -a 256 -c SHA256SUMS)
[ "$(plutil -extract version raw -o - "$FOUNDATION_PREVIEW_SDK/module.json")" = "$RELEASE_VERSION" ]
[ "$(plutil -extract target raw -o - "$FOUNDATION_PREVIEW_SDK/module.json")" = arm64-apple-ios18.0-macabi ]
[ "$(plutil -extract api raw -o - "$FOUNDATION_PREVIEW_SDK/module.json")" = foundation.renderer-swiftui ]
SDK="$(xcrun --sdk macosx --show-sdk-path)"
OUTPUT="$ROOT/build"
APP="$OUTPUT/LittlePressSwiftUIPreview.app"
mkdir -p "$APP/Contents/MacOS" "$OUTPUT/module-cache"
xcrun swiftc -target arm64-apple-ios18.0-macabi -sdk "$SDK" -D DEBUG -O -parse-as-library \
  -F "$SDK/System/iOSSupport/System/Library/Frameworks" -I "$SDK/System/iOSSupport/usr/include" \
  -module-cache-path "$OUTPUT/module-cache" \
  -I "$FOUNDATION_PREVIEW_SDK" -L "$FOUNDATION_PREVIEW_SDK" \
  "$ROOT/Sources/PreviewRequest/PreviewRequest.swift" "$ROOT/Sources/CatalystHost/HTTPServer.swift" \
  "$ROOT/Sources/CatalystHost/CatalystMain.swift" \
  -lLittlePressSwiftUI -lLittlePressSurfaceSpec \
  -o "$APP/Contents/MacOS/LittlePressSwiftUIPreview"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.littlepress.swiftui-preview</string>
<key>CFBundleName</key><string>LittlePress SwiftUI Preview</string>
<key>CFBundleExecutable</key><string>LittlePressSwiftUIPreview</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>$RELEASE_VERSION</string>
<key>LSUIElement</key><true/>
<key>LSMinimumSystemVersion</key><string>15.0</string>
<key>UIDeviceFamily</key><array><integer>2</integer></array>
<key>NSHighResolutionCapable</key><true/>
<key>UIApplicationSceneManifest</key><dict>
<key>UIApplicationSupportsMultipleScenes</key><false/>
<key>UISceneConfigurations</key><dict><key>UIWindowSceneSessionRoleApplication</key><array><dict>
<key>UISceneConfigurationName</key><string>Default</string>
<key>UISceneDelegateClassName</key><string>PreviewSceneDelegate</string>
</dict></array></dict>
</dict>
</dict></plist>
PLIST
codesign --force --sign - "$APP"
xcrun swiftc -module-cache-path "$OUTPUT/module-cache" "$ROOT/Sources/HiddenLauncher/main.swift" -o "$OUTPUT/launch-hidden"
echo "$APP"
