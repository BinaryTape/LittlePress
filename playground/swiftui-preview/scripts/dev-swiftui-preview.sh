#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
supervised=0
build=1
for option in "$@"; do
  case "$option" in
    --supervised) supervised=1 ;;
    --no-build) build=0 ;;
    *) printf 'Usage: %s [--supervised] [--no-build]\n' "$0" >&2; exit 2 ;;
  esac
done
if [ "$(uname -s)" != Darwin ] || [ "${LITTLEPRESS_PLAYGROUND_ENV:-}" != local-debug ] || [ "${LITTLEPRESS_LOCAL_NATIVE_PREVIEW:-}" != 1 ]; then
  echo 'SwiftUI preview requires macOS, LITTLEPRESS_PLAYGROUND_ENV=local-debug and LITTLEPRESS_LOCAL_NATIVE_PREVIEW=1' >&2
  exit 78
fi
export LITTLEPRESS_SWIFTUI_PREVIEW_PORT="${LITTLEPRESS_SWIFTUI_PREVIEW_PORT:-8211}"
if lsof -nP -iTCP:"$LITTLEPRESS_SWIFTUI_PREVIEW_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Port $LITTLEPRESS_SWIFTUI_PREVIEW_PORT is in use; preserve the existing service." >&2
  exit 1
fi
[ "$build" = 0 ] || "$ROOT/playground/swiftui-preview/scripts/check-swiftui-preview.sh"
preview_pid=$("$ROOT/playground/swiftui-preview/build/launch-hidden" "$ROOT/playground/swiftui-preview/build/LittlePressSwiftUIPreview.app")
cleanup() {
  kill "$preview_pid" 2>/dev/null || true
  for attempt in {1..40}; do
    kill -0 "$preview_pid" 2>/dev/null || return 0
    sleep 0.1
  done
  kill -KILL "$preview_pid" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
for attempt in {1..30}; do
  if curl --noproxy '*' --fail --silent --max-time 1 "http://127.0.0.1:$LITTLEPRESS_SWIFTUI_PREVIEW_PORT/health" >/dev/null; then
    echo "SwiftUI local-debug preview ready: PID $preview_pid, 127.0.0.1:$LITTLEPRESS_SWIFTUI_PREVIEW_PORT"
    if [ "$supervised" = 1 ]; then
      while kill -0 "$preview_pid" 2>/dev/null; do sleep 1; done
    else
      trap - EXIT INT TERM
    fi
    exit 0
  fi
  kill -0 "$preview_pid" 2>/dev/null || { echo 'SwiftUI preview exited before becoming ready' >&2; exit 1; }
  sleep 0.2
done
echo "SwiftUI preview PID $preview_pid did not become ready; inspect this local process." >&2
exit 1
