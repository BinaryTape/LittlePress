#!/usr/bin/env bash
# Prepare the pinned Rust toolchain on the native CI runners without changing their defaults.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
if ! command -v rustup >/dev/null 2>&1; then
  export CARGO_HOME="$RUNNER_TEMP/littlepress-native-cargo"
  export RUSTUP_HOME="$RUNNER_TEMP/littlepress-native-rustup"
  curl --proto '=https' --tlsv1.2 -fsSL https://sh.rustup.rs | \
    sh -s -- -y --no-modify-path --profile minimal --default-toolchain none
  export PATH="$CARGO_HOME/bin:$PATH"
  printf 'CARGO_HOME=%s\nRUSTUP_HOME=%s\n' "$CARGO_HOME" "$RUSTUP_HOME" >> "$GITHUB_ENV"
  printf '%s\n' "$CARGO_HOME/bin" >> "$GITHUB_PATH"
fi

# Running inside the crate uses rust-toolchain.toml even when the runner has another default.
(
  cd "$REPO_ROOT/generation/answer-core"
  cargo --version
  if [ "$1" = android ]; then
    tools="$RUNNER_TEMP/littlepress-native-tools"
    cargo install --locked --version 4.1.2 --root "$tools" cargo-ndk
    printf '%s\n' "$tools/bin" >> "$GITHUB_PATH"
  fi
)

if [ "$1" = android ]; then
  # shellcheck source=ui-foundation/android/scripts/require-sdk.sh
  source "$REPO_ROOT/ui-foundation/android/scripts/require-sdk.sh"
  ndk_version=28.2.13676358
  ndk="$ANDROID_HOME/ndk/$ndk_version"
  if [ ! -f "$ndk/source.properties" ]; then
    sdkmanager="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"
    (set +o pipefail; yes | "$sdkmanager" --licenses)
    "$sdkmanager" "ndk;$ndk_version" < /dev/null
  fi
  test -f "$ndk/source.properties"
  printf 'ANDROID_NDK_HOME=%s\n' "$ndk" >> "$GITHUB_ENV"
fi
