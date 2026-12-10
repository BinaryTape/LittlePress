#!/usr/bin/env bash
# Exercise the actual Linux x64 renderer and Chinese font, with the hosted resource limits.
set -euo pipefail
LP_CHECK_REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
# In CI each run builds under its own tags, so two jobs on one Docker daemon never run or
# remove each other's images.
LP_CHECK_SUFFIX="${CI:+-${GITHUB_RUN_ID:-$$}-${GITHUB_RUN_ATTEMPT:-0}}"
LP_CHECK_WORKER="${1:-littlepress-compose-preview:smoke$LP_CHECK_SUFFIX}"
LP_CHECK_RELAY="${2:-littlepress-playground:compose-smoke$LP_CHECK_SUFFIX}"
LP_CHECK_CONTAINER=""
LP_CHECK_PLAYGROUND=""
LP_CHECK_NETWORK=""
LP_CHECK_BUILT=0
LP_CHECK_OUTPUT="${LP_COMPOSE_SMOKE_OUTPUT:-$LP_CHECK_REPO/build/compose-image-smoke}"
cleanup() {
  code=$?
  if [[ $code != 0 && -n "$LP_CHECK_CONTAINER" ]]; then docker logs --tail 60 "$LP_CHECK_CONTAINER" >&2 || true; fi
  [[ -z "$LP_CHECK_PLAYGROUND" ]] || docker rm --force "$LP_CHECK_PLAYGROUND" >/dev/null 2>&1 || true
  [[ -z "$LP_CHECK_CONTAINER" ]] || docker rm --force "$LP_CHECK_CONTAINER" >/dev/null 2>&1 || true
  [[ -z "$LP_CHECK_NETWORK" ]] || docker network rm "$LP_CHECK_NETWORK" >/dev/null 2>&1 || true
  # A self-hosted CI runner keeps its Docker store between jobs, and images left by every
  # run filled the Linux runner's disk. Remove exactly the images this run built; the
  # daemon is shared with the machine's other projects, so nothing wider is pruned.
  # Local runs keep the images for inspection.
  if [[ "$LP_CHECK_BUILT" == 1 && -n "${CI:-}" ]]; then
    docker image rm --force "$LP_CHECK_WORKER" "$LP_CHECK_RELAY" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT INT TERM
if [[ $# -eq 0 ]]; then
  LP_CHECK_BUILT=1
  "$LP_CHECK_REPO/playground/compose-preview/scripts/build-compose-preview-image.sh" "$LP_CHECK_WORKER" --no-build
  if [[ -n "${CI_DOCKER_CACHE_DIR:-}" ]]; then
    cache_dir="$CI_DOCKER_CACHE_DIR/playground"
    cache_new="$CI_DOCKER_CACHE_DIR/playground-new"
    rm -rf "$cache_new"
    mkdir -p "$CI_DOCKER_CACHE_DIR"
    cache_args=(--cache-to "type=local,dest=$cache_new,mode=max")
    if [[ -d "$cache_dir" ]]; then
      cache_args+=(--cache-from "type=local,src=$cache_dir")
    fi
    docker buildx build --load --platform linux/amd64 "${cache_args[@]}" \
      -f "$LP_CHECK_REPO/playground/service/Dockerfile" \
      -t "$LP_CHECK_RELAY" "$LP_CHECK_REPO"
    rm -rf "$cache_dir" && mv "$cache_new" "$cache_dir"
  else
    docker build --platform linux/amd64 -f "$LP_CHECK_REPO/playground/service/Dockerfile" \
      -t "$LP_CHECK_RELAY" "$LP_CHECK_REPO"
  fi
fi
mkdir -p "$LP_CHECK_OUTPUT"
LP_CHECK_NETWORK="lp-compose-smoke-$$"
docker network create --internal "$LP_CHECK_NETWORK" >/dev/null
LP_CHECK_CONTAINER="$(docker run --detach --platform linux/amd64 --network "$LP_CHECK_NETWORK" --network-alias compose-preview \
  --read-only --tmpfs /tmp:rw,nosuid,nodev,size=128m,mode=1777 \
  --memory 1536m --cpus 1.5 --cap-drop ALL --security-opt no-new-privileges:true "$LP_CHECK_WORKER")"
ready=0
for ((attempt=0; attempt<60; attempt++)); do
  if docker exec "$LP_CHECK_CONTAINER" curl --fail --silent --max-time 2 http://127.0.0.1:8210/health >/dev/null; then
    ready=1; break
  fi
  sleep 1
done
if [[ "$ready" != 1 ]]; then docker logs --tail 40 "$LP_CHECK_CONTAINER" >&2; exit 1; fi
# The subset must include Chinese glyphs; an empty or Latin-only font cannot silently pass.
docker exec "$LP_CHECK_CONTAINER" fc-query --format '%{charset}' /app/fonts/NotoSansCJKsc-CJK.otf | node -e '
let input = "";
process.stdin.on("data", (part) => { input += part; });
process.stdin.on("end", () => {
  const spans = input.trim().split(/\s+/).map((span) => span.split("-").map((n) => parseInt(n, 16)));
  if (![..."线上中文预览"].every((c) => spans.some(([a, b = a]) => a <= c.codePointAt(0) && c.codePointAt(0) <= b))) process.exit(1);
});'
# The Playground image listens on every interface, so it refuses to start without a token.
LP_CHECK_TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
start_playground() {
  LP_CHECK_PLAYGROUND="$(docker run --detach --platform linux/amd64 --network "$LP_CHECK_NETWORK" \
    --env LITTLEPRESS_COMPOSE_PREVIEW_HOST=compose-preview \
    --env LITTLEPRESS_TOKEN="$LP_CHECK_TOKEN" \
    --user "$(id -u):$(id -g)" --volume "$LP_CHECK_OUTPUT:/evidence" "$LP_CHECK_RELAY")"
}
wait_playground() {
  for ((attempt=0; attempt<60; attempt++)); do
    if docker exec "$LP_CHECK_PLAYGROUND" python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8200/health', timeout=2)" >/dev/null 2>&1; then return; fi
    sleep 1
  done
  docker logs --tail 40 "$LP_CHECK_PLAYGROUND" >&2
  return 1
}
render() {
  docker exec "$LP_CHECK_PLAYGROUND" python -m littlepress_playground.preview.smoke --output /evidence
}
start_playground
wait_playground
docker exec "$LP_CHECK_PLAYGROUND" python -c '
from littlepress_playground.aegis_live.generation import RULES_PATH
assert RULES_PATH.read_text(encoding="utf-8").strip(), RULES_PATH
'
render
# Neither a restart nor a fresh container may leave the relay attached to stale loopback.
docker restart --time 5 "$LP_CHECK_PLAYGROUND" >/dev/null
wait_playground
render
docker rm --force "$LP_CHECK_PLAYGROUND" >/dev/null
start_playground
wait_playground
render
[[ "$(docker port "$LP_CHECK_CONTAINER")" == "" ]]
echo '[compose-image] Linux x64 Chinese previews passed, including Playground restart and recreation.'
