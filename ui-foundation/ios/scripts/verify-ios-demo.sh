#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
DEMO_DIR="${ROOT_DIR}/ui-foundation/ios/DemoApp"
PROJECT_FILE="${DEMO_DIR}/LittlePressDemo.xcodeproj"
PBXPROJ_FILE="${PROJECT_FILE}/project.pbxproj"

PREPARE_ONLY=false
case "${1:-}" in
  "") ;;
  --prepare-only) PREPARE_ONLY=true ;;
  *)
    echo "Usage: $0 [--prepare-only]" >&2
    exit 2
    ;;
esac

if ! command -v xcodebuild >/dev/null 2>&1; then
  echo "xcodebuild is required to verify the iOS demo app." >&2
  exit 1
fi

# Preset freshness (ui-foundation/ios/DemoApp/Resources/presets included) is checked once, on Linux, by
# scripts/ci/core.sh; it is pure Python/Node and does not need a Mac.

# The Chat tab links the on-device answer compiler (generation/answer-core/swift), whose
# XCFramework and Aegis checker bundle are build outputs: build them first. Needs the Rust iOS
# targets and generation/aegis-check dependencies (generation/answer-core/README.md).
"${ROOT_DIR}/generation/answer-core/scripts/build-ios.sh"

XCODEGEN_BIN="$("${ROOT_DIR}/ui-foundation/ios/scripts/install-xcodegen.sh")"

rm -rf "${PROJECT_FILE}"

(
  cd "${DEMO_DIR}"
  "${XCODEGEN_BIN}" generate
)

if [[ ! -f "${PBXPROJ_FILE}" ]]; then
  echo "Expected generated project file at ${PBXPROJ_FILE}" >&2
  exit 1
fi

if ! grep -q 'XCLocalSwiftPackageReference "../LittlePressSDK"' "${PBXPROJ_FILE}"; then
  echo "Generated iOS demo project must keep LittlePressSDK as a local Swift package reference." >&2
  exit 1
fi

if ! grep -q 'relativePath = ../LittlePressSDK;' "${PBXPROJ_FILE}"; then
  echo "Generated iOS demo project must resolve LittlePressSDK through ../LittlePressSDK." >&2
  exit 1
fi

# The built-in Atlas compositions ship inside LittlePressSwiftUI; the demo must not inject them.
if grep -q 'LittlePressAtlasSwiftUI\|atlas/renderer-swiftui' "${PBXPROJ_FILE}"; then
  echo "Generated iOS demo project must not reference a separate Atlas package." >&2
  exit 1
fi

if grep -q 'XCRemoteSwiftPackageReference\|repositoryURL =' "${PBXPROJ_FILE}"; then
  echo "Generated iOS demo project must not contain remote Swift package references." >&2
  exit 1
fi

if [[ "${PREPARE_ONLY}" = true ]]; then
  exit 0
fi

# One simulator architecture is enough to prove the demo builds; ARCHS/ONLY_ACTIVE_ARCH keep
# xcodebuild from also compiling the x86_64 simulator slice nobody runs in CI.
xcodebuild \
  -project "${PROJECT_FILE}" \
  -scheme LittlePressDemo \
  -configuration Debug \
  -destination "generic/platform=iOS Simulator" \
  ARCHS=arm64 ONLY_ACTIVE_ARCH=YES \
  build
