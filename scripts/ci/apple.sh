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

# Each phase is a collapsible log group and reports its duration; the table at exit (also written to
# the job summary on GitHub) shows where the job's time goes, including after a failure.
TIMINGS=()
PHASE=""
PHASE_START=0
timed() {
  PHASE="$1"
  PHASE_START=$SECONDS
  shift
  printf '::group::%s\n' "$PHASE"
  "$@"
  printf '::endgroup::\n'
  TIMINGS+=("$(printf '| %s | %ss |' "$PHASE" "$((SECONDS - PHASE_START))")")
  PHASE=""
}
# A phase that fails (set -e) or is cancelled never returns to timed, so it is closed and listed here.
report_timings() {
  if [ -n "$PHASE" ]; then
    printf '::endgroup::\n'
    TIMINGS+=("$(printf '| %s (unfinished) | %ss |' "$PHASE" "$((SECONDS - PHASE_START))")")
  fi
  [ "${#TIMINGS[@]}" -gt 0 ] || return 0
  {
    printf '| Apple phase | Time |\n| --- | --- |\n'
    printf '%s\n' "${TIMINGS[@]}"
    printf '| Total | %ss |\n' "$SECONDS"
  } | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
}
trap report_timings EXIT

kotlin_ios_compile() {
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
}

if wants "$RUN_KN_IOS"; then
  timed "Kotlin/Native iOS compile" kotlin_ios_compile
fi

pick_simulator() {
  xcrun simctl list devices available -j | python3 -c '
import json, sys
devices = json.load(sys.stdin)["devices"]
ids = [d["udid"] for runtime, items in sorted(devices.items(), reverse=True)
       if "iOS" in runtime for d in items if d["name"].startswith("iPhone")]
print(ids[0] if ids else "")
'
}

SIMULATOR_ID=""
pick_simulator_id() {
  SIMULATOR_ID="$(pick_simulator)"
  if [ -z "$SIMULATOR_ID" ]; then
    echo "No available iPhone simulator for the LittlePress package tests." >&2
    exit 1
  fi
}

# Building and testing are separate xcodebuild actions so each reports its own time; together they
# do what `xcodebuild test` does. Builds stay quiet; test runs print every test case with its time.
quiet_build() {
  if [ "$1" = build-for-testing ]; then echo -quiet; fi
}
package_tests() {
  (
    cd "$REPO_ROOT/ui-foundation/ios/LittlePressSDK"
    # shellcheck disable=SC2046 # an absent -quiet must expand to no argument at all
    xcodebuild "$1" -scheme LittlePress-Package -destination "id=$SIMULATOR_ID" $(quiet_build "$1")
  )
}
DEMO_TESTS=(
  -only-testing:LittlePressDemoTests/LocalLiveBackendTests
  -only-testing:LittlePressDemoTests/StudioReportClientTests
  -only-testing:LittlePressDemoTests/StudioReportStreamConformanceTests
  -only-testing:LittlePressDemoTests/HostComponentRegistrationTests
  -only-testing:LittlePressDemoTests/OlderSystemLaunchTests
)
demo_tests() {
  local action="$1"
  # shellcheck disable=SC2046 # an absent -quiet must expand to no argument at all
  xcodebuild "$action" \
    -project "$REPO_ROOT/ui-foundation/ios/DemoApp/LittlePressDemo.xcodeproj" \
    -scheme LittlePressDemo \
    -configuration Debug \
    -destination "id=$SIMULATOR_ID" \
    "${DEMO_TESTS[@]}" \
    $(quiet_build "$action")
}

if wants "$RUN_APPLE"; then
  # The SwiftUI renderer (default registry, diagnostics and built-in name protection) is
  # UIKit-only, so `swift test` on macOS skips it. The same package tests also run on an iOS simulator.
  timed "SwiftUI preview check" "$REPO_ROOT/playground/swiftui-preview/scripts/check-swiftui-preview.sh"
  timed "swift test (macOS)" swift test --package-path "$REPO_ROOT"
  timed "Pick iOS simulator" pick_simulator_id
  timed "Boot iOS simulator" xcrun simctl bootstatus "$SIMULATOR_ID" -b
  timed "LittlePress-Package build-for-testing (simulator)" package_tests build-for-testing
  timed "LittlePress-Package tests (simulator)" package_tests test-without-building
  # Prepare the answer checker bundle, regenerate LittlePressDemo.xcodeproj and check its local
  # package references, then let Demo build-for-testing compile both the app and test targets once
  # instead of running a separate `xcodebuild build` first.
  timed "Prepare iOS demo (answer checker & project)" "$REPO_ROOT/ui-foundation/ios/scripts/verify-ios-demo.sh" --prepare-only
  timed "swift test (answer-core)" swift test --package-path "$REPO_ROOT/generation/answer-core/swift"
  # Run the demo's local Live, remote Report, and Host component tests on the same simulator as LittlePress-Package.
  timed "Demo build-for-testing (simulator)" demo_tests build-for-testing
  timed "Demo tests (simulator)" demo_tests test-without-building
  # The demo's UI tests need a Simulator and only xcodebuild can run them. They are NOT part of
  # this job: on the self-hosted runner the XCTest host connection never completes, and every
  # test in `LittlePressDemoUITests` fails without reaching an assertion -- including
  # `FormInteractionUITests`, which this branch does not touch. A job that fails for its own
  # infrastructure reasons teaches nothing, so the suite stays a local command documented in
  # ui-foundation/ios/README.md until a runner can actually run it.
fi
