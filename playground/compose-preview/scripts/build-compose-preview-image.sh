#!/usr/bin/env bash
# Build a private Linux x64 runtime image from the owner's portable JVM distribution.
set -euo pipefail
LP_PREVIEW_REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
LP_PREVIEW_TAG="${1:-littlepress-compose-preview:$(git -C "$LP_PREVIEW_REPO" rev-parse --short=12 HEAD)}"
LP_PREVIEW_DIST="$LP_PREVIEW_REPO/playground/compose-preview/build/install/compose-preview"
if [[ "${2:-}" != --no-build ]]; then
  "$LP_PREVIEW_REPO/ui-foundation/android/scripts/build-preview-sdk.sh"
  "$LP_PREVIEW_REPO/playground/compose-preview/gradlew" -p "$LP_PREVIEW_REPO/playground/compose-preview" \
    -PfoundationRepository="$LP_PREVIEW_REPO/ui-foundation/android/build/preview-maven" installDist --no-daemon
fi
[[ -x "$LP_PREVIEW_DIST/bin/compose-preview" ]] || { echo 'Build the Compose preview distribution first.' >&2; exit 1; }
"$LP_PREVIEW_REPO/playground/scripts/fetch-preview-fonts.sh"
mkdir -p "$LP_PREVIEW_REPO/build"
LP_PREVIEW_STAGE="$(mktemp -d "$LP_PREVIEW_REPO/build/compose-image.XXXXXX")"
trap 'rm -rf "$LP_PREVIEW_STAGE"' EXIT
cp "$LP_PREVIEW_REPO/playground/compose-preview/Dockerfile" "$LP_PREVIEW_STAGE/"
cp -R "$LP_PREVIEW_DIST" "$LP_PREVIEW_STAGE/compose-preview"
mkdir "$LP_PREVIEW_STAGE/native"
# Reuse the build JDK's archive tool, rather than installing unzip in the runtime image.
LP_PREVIEW_JAR="${JAVA_HOME:+$JAVA_HOME/bin/}jar"
command -v "$LP_PREVIEW_JAR" >/dev/null || { echo 'The preview image builder requires a JDK (jar).' >&2; exit 1; }
(
  cd "$LP_PREVIEW_STAGE/native"
  "$LP_PREVIEW_JAR" --extract --file "$LP_PREVIEW_STAGE"/compose-preview/lib/skiko-awt-runtime-linux-x64-*.jar libskiko-linux-x64.so
)
mkdir "$LP_PREVIEW_STAGE/fonts"
cp "$LP_PREVIEW_REPO/build/preview-fonts/NotoSansCJKsc-CJK.otf" "$LP_PREVIEW_STAGE/fonts/"
cp "$LP_PREVIEW_REPO/playground/compose-preview/licenses/NotoSansCJKsc-LICENSE.txt" "$LP_PREVIEW_STAGE/fonts/"
if [[ -n "${CI_DOCKER_CACHE_DIR:-}" ]]; then
  cache_dir="$CI_DOCKER_CACHE_DIR/compose-preview"
  cache_new="$CI_DOCKER_CACHE_DIR/compose-preview-new"
  rm -rf "$cache_new"
  mkdir -p "$CI_DOCKER_CACHE_DIR"
  cache_args=(--cache-to "type=local,dest=$cache_new,mode=max")
  if [[ -d "$cache_dir" ]]; then
    cache_args+=(--cache-from "type=local,src=$cache_dir")
  fi
  docker buildx build --load --platform linux/amd64 "${cache_args[@]}" -t "$LP_PREVIEW_TAG" "$LP_PREVIEW_STAGE"
  rm -rf "$cache_dir" && mv "$cache_new" "$cache_dir"
else
  docker build --platform linux/amd64 -t "$LP_PREVIEW_TAG" "$LP_PREVIEW_STAGE"
fi
