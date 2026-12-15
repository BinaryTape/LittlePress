#!/usr/bin/env bash
# CI job "apple" (runs on macOS -- see vars.MAC_RUNS_ON in the workflow): only the checks that
# truly need a Mac -- the Kotlin/Native iOS compile gate (see docs/architecture/surface-pipeline.md;
# Kotlin's cross-compilation of Apple klibs from Linux is still trial-only, so this stays on macOS
# instead), the SwiftUI preview, the LittlePress Swift package tests, and the iOS demo app build.
#
# Both sections are individually skippable with env vars the "changes" job sets from
# dorny/paths-filter output (see .github/ci-paths.yml). Both default to "true", so running this
# script directly -- locally, or from scripts/ci/check.sh -- always runs everything.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

RUN_FULL="${CI_FULL:-true}"
RUN_KN_IOS="${CI_KN_IOS:-true}"
RUN_APPLE="${CI_APPLE:-true}"

wants() {
  [ "$RUN_FULL" = "true" ] || [ "$1" = "true" ]
}

if wants "$RUN_KN_IOS"; then
  # CMP compatibility gate (docs/architecture/surface-pipeline.md): the Android reference renderer
  # uses Compose and has to stay compilable for iOS. Without this gate "kept CMP-compatible" rots
  # on the first Android-only API someone drops into commonMain.
  #
  # ui-foundation/android's own build.gradle.kts modules apply the Android Gradle plugin, so this needs
  # ANDROID_HOME even though the task itself only touches the iOS simulator target.
  (
    cd "$REPO_ROOT/ui-foundation/android"
    # shellcheck source=../../ui-foundation/android/scripts/require-sdk.sh
    source "$REPO_ROOT/ui-foundation/android/scripts/require-sdk.sh"
    ./gradlew \
      :sdk-export:compileKotlinIosSimulatorArm64 \
      :sdk-runtime:compileKotlinIosSimulatorArm64 \
      :sdk-renderer-compose:compileKotlinIosSimulatorArm64 \
      --no-daemon
  )
fi

if wants "$RUN_APPLE"; then
  "$REPO_ROOT/playground/swiftui-preview/scripts/check-swiftui-preview.sh"
  swift test --package-path "$REPO_ROOT"
  # The SwiftUI renderer (default registry, diagnostics and built-in name protection) is
  # UIKit-only, so `swift test` on macOS skips it. Run the same package tests on an iOS simulator.
  SIMULATOR_ID="$(xcrun simctl list devices available -j | python3 -c '
import json, sys
devices = json.load(sys.stdin)["devices"]
ids = [d["udid"] for runtime, items in sorted(devices.items(), reverse=True)
       if "iOS" in runtime for d in items if d["name"].startswith("iPhone")]
print(ids[0] if ids else "")
')"
  if [ -z "$SIMULATOR_ID" ]; then
    echo "No available iPhone simulator for the LittlePress package tests." >&2
    exit 1
  fi
  (
    cd "$REPO_ROOT/ui-foundation/ios/LittlePressSDK"
    xcodebuild test -scheme LittlePress-Package -destination "id=$SIMULATOR_ID" -quiet
  )
  "$REPO_ROOT/ui-foundation/ios/scripts/verify-ios-demo.sh"
  swift test --package-path "$REPO_ROOT/generation/answer-core/swift"
  # Run the demo's local Live, remote Report, and Host component tests on the same simulator as LittlePress-Package.
  xcodebuild test \
    -project "$REPO_ROOT/ui-foundation/ios/DemoApp/LittlePressDemo.xcodeproj" \
    -scheme LittlePressDemo \
    -destination "id=$SIMULATOR_ID" \
    -only-testing:LittlePressDemoTests/LocalLiveBackendTests \
    -only-testing:LittlePressDemoTests/StudioReportClientTests \
    -only-testing:LittlePressDemoTests/StudioReportStreamConformanceTests \
    -only-testing:LittlePressDemoTests/HostComponentRegistrationTests \
    -quiet
  # The demo's UI tests need a Simulator and only xcodebuild can run them. They are NOT part of
  # this job: on the self-hosted runner the XCTest host connection never completes, and every
  # test in `LittlePressDemoUITests` fails without reaching an assertion -- including
  # `FormInteractionUITests`, which this branch does not touch. A job that fails for its own
  # infrastructure reasons teaches nothing, so the suite stays a local command documented in
  # ui-foundation/ios/README.md until a runner can actually run it.
fi
