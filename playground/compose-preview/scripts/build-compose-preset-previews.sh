#!/usr/bin/env bash
# Render only the public Widget catalog; temporary worker and images belong to this build.
set -euo pipefail
LP_PRESET_REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
LP_PRESET_IMAGE="${1:?Usage: build-compose-preset-previews.sh IMAGE OUTPUT}"
LP_PRESET_OUTPUT="${2:?Usage: build-compose-preset-previews.sh IMAGE OUTPUT}"
LP_PRESET_CONTAINER=""
LP_PRESET_STARTED=$SECONDS
trap '[[ -z "$LP_PRESET_CONTAINER" ]] || docker rm --force "$LP_PRESET_CONTAINER" >/dev/null 2>&1 || true' EXIT
LP_PRESET_ID="$(docker image inspect --format '{{.Id}}' "$LP_PRESET_IMAGE")"
LP_PRESET_CONTAINER="$(docker run --detach --platform linux/amd64 --publish 127.0.0.1::8210 \
  --memory 1536m --cpus 1.5 --read-only --tmpfs /tmp:rw,nosuid,nodev,size=128m,mode=1777 \
  --cap-drop ALL --security-opt no-new-privileges:true "$LP_PRESET_ID")"
LP_PRESET_PORT="$(docker port "$LP_PRESET_CONTAINER" 8210/tcp | sed 's/^127\.0\.0\.1://')"
ready=0
for ((attempt=0; attempt<60; attempt++)); do
  if curl --fail --silent --max-time 2 "http://127.0.0.1:$LP_PRESET_PORT/health" >/dev/null; then ready=1; break; fi
  sleep 1
done
if [[ "$ready" != 1 ]]; then docker logs --tail 40 "$LP_PRESET_CONTAINER" >&2; exit 1; fi
node "$LP_PRESET_REPO/playground/web/scripts/build-compose-preset-previews.mjs" \
  "http://127.0.0.1:$LP_PRESET_PORT" "$LP_PRESET_OUTPUT" "$LP_PRESET_ID" "$(git -C "$LP_PRESET_REPO" rev-parse HEAD)"
echo "[compose-presets] Finished in $((SECONDS - LP_PRESET_STARTED))s (temporary worker startup and preset rendering)."
