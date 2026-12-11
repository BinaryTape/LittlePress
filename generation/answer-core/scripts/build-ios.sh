#!/usr/bin/env bash
# Builds littlepress-answer-ffi for iOS devices, the iOS Simulator and macOS (for `swift test`)
# and packs the static libraries into swift/build/LittlePressAnswerFFI.xcframework, which the
# LittlePressLocalAnswers Swift package links, then bundles the Aegis UI checker for the optional
# LittlePressAegisCheck target.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CARGO="${CARGO:-cargo}"
export IPHONEOS_DEPLOYMENT_TARGET="${IPHONEOS_DEPLOYMENT_TARGET:-15.0}"
export MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-13.0}"
TARGETS=(aarch64-apple-ios aarch64-apple-ios-sim aarch64-apple-darwin)
OUT="$ROOT/swift/build/LittlePressAnswerFFI.xcframework"
LIB=liblittlepress_answer_ffi.a

build_xcframework() {
  # rust-toolchain.toml pins the toolchain with only the WASM target; Apple's are added here.
  if command -v rustup >/dev/null; then
    (cd "$ROOT" && rustup target add "${TARGETS[@]}" >/dev/null)
  fi

  for target in "${TARGETS[@]}"; do
    # macOS 27 rejects some stripped proc-macro libraries from the pinned Rust toolchain.
    # Keep debug info in the host-side build tools (rust-lang/rust#157750).
    (
      cd "$ROOT"
      "$CARGO" build --locked --config 'profile.release.build-override.strip="none"' \
        -p littlepress-answer-ffi --release --target "$target"
    )
  done

  HEADERS="$(mktemp -d)"
  trap 'rm -rf "$HEADERS"' EXIT
  cp "$ROOT/crates/ffi/include/littlepress_answer_ffi.h" "$ROOT/crates/ffi/include/module.modulemap" "$HEADERS/"

  rm -rf "$OUT"
  args=()
  for target in "${TARGETS[@]}"; do
    args+=(-library "$ROOT/target/$target/release/$LIB" -headers "$HEADERS")
  done
  xcodebuild -create-xcframework "${args[@]}" -output "$OUT" >/dev/null
  echo "Built $OUT"
}

# The Apple CI job builds the XCFramework in a step of its own, or restores it from a cache keyed on
# every input of this build (crates/, the Cargo manifest and lockfile, rust-toolchain.toml and this
# script), then sets ANSWER_FFI_PREBUILT=true so later calls reuse it instead of running cargo.
if [ "${ANSWER_FFI_PREBUILT:-}" = true ] && [ -f "$OUT/Info.plist" ]; then
  echo "Reusing the prebuilt $OUT"
else
  build_xcframework
fi
if [ "${1:-}" = --xcframework-only ]; then
  exit 0
fi

# The optional LittlePressAegisCheck target: the Aegis UI checker bundled for a web view.
"$ROOT/scripts/build-native-checker.sh" "$ROOT/swift/Sources/LittlePressAegisCheck/build/aegis-check"
