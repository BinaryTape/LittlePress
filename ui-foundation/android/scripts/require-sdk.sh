#!/usr/bin/env bash
# Resolve ANDROID_HOME (or fail with a clear message) and export it for the caller. Looks in
# ANDROID_HOME, ANDROID_SDK_ROOT, ui-foundation/android/local.properties, then Android Studio's default.
#
# Meant to be sourced, not executed: `source "<repo>/ui-foundation/android/scripts/require-sdk.sh"`.
# It never reads a shell profile (~/.zshrc, ~/.bash_profile, …) on purpose: a self-hosted
# runner started as a launchd (macOS) or systemd (Linux) service does not read those, so
# ANDROID_HOME has to reach this process through the service's own environment instead. See
# scripts/README.md "Self-Hosted CI Runners" for how to set that on a self-hosted runner; GitHub's
# own hosted ubuntu-latest/macos-latest runners already export ANDROID_HOME, so this is a no-op
# there.
ANDROID_SCRIPTS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ANDROID_ROOT="$(cd "$ANDROID_SCRIPTS_DIR/.." && pwd)"

_require_sdk_directory="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
if [ -z "$_require_sdk_directory" ] && [ -f "$ANDROID_ROOT/local.properties" ]; then
  _require_sdk_directory="$(sed -n 's/^sdk.dir=//p' "$ANDROID_ROOT/local.properties")"
fi

# Android Studio installs the SDK here and sets nothing in the environment; most people with
# Android Studio have never set ANDROID_HOME.
if [ -z "$_require_sdk_directory" ]; then
  case "$(uname -s)" in
    Darwin) _require_sdk_default="${HOME:-}/Library/Android/sdk" ;;
    *) _require_sdk_default="${HOME:-}/Android/Sdk" ;;
  esac
  [ -n "${HOME:-}" ] && [ -d "$_require_sdk_default" ] && _require_sdk_directory="$_require_sdk_default"
  unset _require_sdk_default
fi

if [ -z "$_require_sdk_directory" ] || [ ! -d "$_require_sdk_directory" ]; then
  {
    echo "Android SDK not found: install Android Studio (its SDK location is found on its own), or"
    echo "set ANDROID_HOME (or ANDROID_SDK_ROOT) in the environment, or sdk.dir in"
    echo "ui-foundation/android/local.properties."
    echo "On a self-hosted CI runner launched as a service, that environment variable must come"
    echo "from the service's own configuration (its launchd plist / systemd unit, or a runner"
    echo ".env it loads) -- a plain ~/.zshrc export will not reach it."
  } >&2
  exit 1
fi

export ANDROID_HOME="$_require_sdk_directory"
unset _require_sdk_directory ANDROID_SCRIPTS_DIR
