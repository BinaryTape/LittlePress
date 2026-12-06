#!/usr/bin/env bash
# Builds littlepress-answer-ffi for iOS devices, the iOS Simulator and macOS (for `swift test`)
# and packs the static libraries into swift/build/LittlePressAnswerFFI.xcframework, which the
# LittlePressLocalAnswers Swift package links, then bundles the Aegis UI checker for the optional
# LittlePressAegisCheck target (needs generation/aegis-check dependencies: corepack pnpm install).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CARGO="${CARGO:-cargo}"
export IPHONEOS_DEPLOYMENT_TARGET="${IPHONEOS_DEPLOYMENT_TARGET:-15.0}"
export MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-13.0}"
TARGETS=(aarch64-apple-ios aarch64-apple-ios-sim aarch64-apple-darwin)
# rust-toolchain.toml pins the toolchain with only the WASM target; Apple's are added here.
if command -v rustup >/dev/null; then
  (cd "$ROOT" && rustup target add "${TARGETS[@]}" >/dev/null)
fi
OUT="$ROOT/swift/build/LittlePressAnswerFFI.xcframework"
LIB=liblittlepress_answer_ffi.a

for target in "${TARGETS[@]}"; do
  "$CARGO" build --manifest-path "$ROOT/Cargo.toml" -p littlepress-answer-ffi --release --target "$target"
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

# The optional LittlePressAegisCheck target: the Aegis UI checker bundled for a web view.
CHECKER_OUT="$ROOT/swift/Sources/LittlePressAegisCheck/build/aegis-check"
corepack pnpm --dir "$ROOT/../aegis-check" run --silent build:browser -- "$CHECKER_OUT"
