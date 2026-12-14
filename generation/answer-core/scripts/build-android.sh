#!/usr/bin/env bash
# Builds littlepress-answer-android (JNI over the answer core) with cargo-ndk for the device and
# emulator ABIs into android/local-answers/build/jniLibs, which that library packages, then
# bundles the Aegis UI checker into android/aegis-check/build/assets for the optional checker library.
#
# Pass `--jni-only` to build only the JNI libraries (skipping the browser checker).
# Set `ANSWER_ANDROID_PREBUILT=true` (used by CI after restoring a cached jniLibs tree) to reuse
# existing ABI `.so` binaries instead of running cargo-ndk.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CARGO="${CARGO:-cargo}"
ABIS=(arm64-v8a x86_64)
TARGETS=(aarch64-linux-android x86_64-linux-android)
JNI_ONLY=0
if [ "${1:-}" = "--jni-only" ]; then
  JNI_ONLY=1
  shift
fi

OUT="$ROOT/android/local-answers/build/jniLibs"

prebuilt_valid() {
  local abi lib
  for abi in "${ABIS[@]}"; do
    lib="$OUT/$abi/liblittlepress_answer_android.so"
    [ -s "$lib" ] || return 1
  done
  return 0
}

if [ "${ANSWER_ANDROID_PREBUILT:-false}" = "true" ] && prebuilt_valid; then
  echo "Reusing the prebuilt $OUT"
else
  # rust-toolchain.toml pins the toolchain with only the WASM target; Android's are added here.
  if command -v rustup >/dev/null; then
    (cd "$ROOT" && rustup target add "${TARGETS[@]}" >/dev/null)
  fi
  rm -rf "$OUT"
  args=()
  for abi in "${ABIS[@]}"; do
    args+=(-t "$abi")
  done
  # The platform matches the libraries' minSdk.
  (cd "$ROOT" && "$CARGO" ndk "${args[@]}" --platform 29 -o "$OUT" build --locked -p littlepress-answer-android --release)
  echo "Built $OUT"
fi

if [ "$JNI_ONLY" = 1 ]; then
  exit 0
fi
"$ROOT/scripts/build-native-checker.sh" "$ROOT/android/aegis-check/build/assets/aegis-check"
