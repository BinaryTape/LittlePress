#!/usr/bin/env bash
# Builds littlepress-answer-android (JNI over the answer core) with cargo-ndk for the device and
# emulator ABIs into android/local-answers/build/jniLibs, which that library packages, then
# bundles the Aegis UI checker into android/aegis-check/build/assets for the optional checker
# library (needs generation/aegis-check dependencies: corepack pnpm install).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CARGO="${CARGO:-cargo}"
ABIS=(arm64-v8a x86_64)
TARGETS=(aarch64-linux-android x86_64-linux-android)
# rust-toolchain.toml pins the toolchain with only the WASM target; Android's are added here.
if command -v rustup >/dev/null; then
  (cd "$ROOT" && rustup target add "${TARGETS[@]}" >/dev/null)
fi
OUT="$ROOT/android/local-answers/build/jniLibs"
rm -rf "$OUT"
args=()
for abi in "${ABIS[@]}"; do
  args+=(-t "$abi")
done
# The platform matches the libraries' minSdk.
(cd "$ROOT" && "$CARGO" ndk "${args[@]}" --platform 29 -o "$OUT" build -p littlepress-answer-android --release)
echo "Built $OUT"
CHECKER_OUT="$ROOT/android/aegis-check/build/assets/aegis-check"
corepack pnpm --dir "$ROOT/../aegis-check" run --silent build:browser -- "$CHECKER_OUT"
