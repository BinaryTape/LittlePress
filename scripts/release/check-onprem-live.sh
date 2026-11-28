#!/usr/bin/env bash
# On-prem acceptance for a live model, without spending anything
# using the packaged API image.
#
# Builds the image a customer installs, then starts, on one Docker network: a fake Chat Completions endpoint
# (scripts/release/onprem/fake_provider.py, run with the image's own Python) and the API. The model key
# and the API token reach the API only as files in LITTLEPRESS_SECRETS_DIR, the way docker
# compose mounts secrets. Then it checks:
#
#   1. /health and /v1/models name both default models, and not the key;
#   2. a daily report over three A4 pages of material completes through engine=live, with
#      model_calls and tokens in usage, synchronously and streamed with partial reports;
#   3. the API refuses a request without the token, and reads the finished run back with it;
#   4. when the provider fails, engine=live fails as `provider`, retryable, with our own
#      sentence, while engine=offline still completes without calling it;
#   5. the key appears in no response and nowhere in the API's log.
#
# Needs a running Docker daemon, curl and jq. Run from anywhere: scripts/release/check-onprem-live.sh
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
IMAGE="littlepress-api:onprem-live"
KEY="sk-onprem-FEATURE-5d1e"
TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
RUN="onprem-$$"
NETWORK="$RUN-net"
SAMPLE="$REPO_ROOT/generation/src/littlepress_generation/report/offline_samples/marketing-profit-conflict"
WORK_DIR="$(mktemp -d)"
SECRETS="$WORK_DIR/secrets"
API=""

cleanup() {
  docker rm --force "$RUN-api" "$RUN-fake" >/dev/null 2>&1 || true
  docker network rm "$NETWORK" >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT INT TERM

fail() {
  printf '[onprem] FAILED: %s\n' "$1" >&2
  docker logs --tail 60 "$RUN-api" >&2 2>&1 || true
  exit 1
}

docker info >/dev/null 2>&1 || fail "Docker is not running."
echo "[onprem] docker build"
docker build --quiet -f "$REPO_ROOT/server/api/Dockerfile" -t "$IMAGE" "$REPO_ROOT" >/dev/null
docker network create "$NETWORK" >/dev/null

docker run --detach --name "$RUN-fake" --network "$NETWORK" \
  --volume "$REPO_ROOT/scripts/release/onprem:/fake:ro" --volume "$SAMPLE:/sample:ro" \
  --entrypoint python "$IMAGE" /fake/fake_provider.py --port 8090 --answer /sample/answer.xml >/dev/null

# One secret per file, named after its variable.
mkdir -p "$SECRETS"
printf '%s\n' "$KEY" >"$SECRETS/LITTLEPRESS_MODEL_API_KEY"
printf '%s\n' "$TOKEN" >"$SECRETS/LITTLEPRESS_TOKEN"
chmod 0644 "$SECRETS"/*


start_api() {
  docker run --detach --name "$RUN-api" --network "$NETWORK" --publish 127.0.0.1::8080 \
    --volume "$SECRETS:/run/secrets:ro" \
    --env LITTLEPRESS_SECRETS_DIR=/run/secrets \
    --env "LITTLEPRESS_MODEL_BASE_URL=http://$RUN-fake:8090/v1" \
    --env LITTLEPRESS_MODEL=fixture-widget-model \
    --env LITTLEPRESS_REPORT_MODEL=fixture-report-model \
    --env LITTLEPRESS_CLOUD_SHUTDOWN_GRACE_SECONDS=120 \
    "$IMAGE" >/dev/null
  API="http://$(docker port "$RUN-api" 8080/tcp | head -n 1)"
  for _ in $(seq 1 120); do
    if [ "$(curl --silent --max-time 2 --output /dev/null --write-out '%{http_code}' "$API/health" || true)" = 200 ]; then
      return
    fi
    [ "$(docker inspect --format '{{.State.Running}}' "$RUN-api")" = true ] || fail "the API exited before /health answered."
    sleep 0.5
  done
  fail "/health did not answer within 60s."
}

post() { # post <name> <query> <body file> [extra curl args...]
  local name="$1" query="$2" body="$3"
  shift 3
  curl --silent --max-time 120 --output "$WORK_DIR/$name.out" --write-out '%{http_code}' \
    --request POST "$API/v1/report-generations$query" \
    --header "Authorization: Bearer $TOKEN" --header "Idempotency-Key: $name" \
    --header 'content-type: application/json' --data @"$body" "$@"
}

start_api
curl --silent "$API/health" >"$WORK_DIR/health.json"
jq --exit-status '.model_count == 2 and .defaults.widget == "fixture-widget-model" and .defaults.report == "fixture-report-model"' \
  "$WORK_DIR/health.json" >/dev/null || fail "/health: $(cat "$WORK_DIR/health.json")"
curl --silent "$API/v1/models" --header "Authorization: Bearer $TOKEN" >"$WORK_DIR/models-response.json"
jq --exit-status 'all(.models[]; .provider == "chat_completions") and .defaults.report == "fixture-report-model"' \
  "$WORK_DIR/models-response.json" >/dev/null || fail "/v1/models metadata did not match configuration."
REPORT_MODEL="$(jq -r '.defaults.report' "$WORK_DIR/models-response.json")"
echo "[onprem] 1. /health $(jq -c '{model_count, defaults}' "$WORK_DIR/health.json")"

# The sample's three tool results plus a campaign breakdown the report does not need: over
# three A4 pages of material, as a daily report's would be.
jq '. + {contract_version: "1.0", request_id: "onprem.daily.1"}
    | .data += [{tool: "get_campaign_breakdown", arguments: {day: "2026-09-24"},
                 result: [range(0; 80) as $i | {campaign_id: "c-\($i)",
                   channel: (["Search", "Social", "Paid ads", "Email"][$i % 4]),
                   spend: (100 + $i * 7), orders: (5 + $i % 13), refunds: ($i % 5),
                   revenue: (400 + $i * 31)}]}]' "$SAMPLE/request.json" >"$WORK_DIR/daily.json"
material="$(jq -c '.data' "$WORK_DIR/daily.json" | wc -c | tr -d ' ')"
[ "$material" -gt 9000 ] || fail "the material is only $material characters."

code="$(post daily-sync "" "$WORK_DIR/daily.json")"
[ "$code" = 200 ] || fail "sync report answered $code: $(head -c 600 "$WORK_DIR/daily-sync.out")"
jq --exit-status --arg model "$REPORT_MODEL" '.status == "completed" and .usage.model_calls == 1
  and .usage.provider == "chat_completions" and .usage.model == $model and .usage.input_tokens > 0
  and (.report.title | length) > 0' "$WORK_DIR/daily-sync.out" >/dev/null || fail "sync report: $(head -c 600 "$WORK_DIR/daily-sync.out")"
run_id="$(jq -r .run_id "$WORK_DIR/daily-sync.out")"
echo "[onprem] 2. live report over $material characters of material: $(jq -c '{status, title: .report.title, usage}' "$WORK_DIR/daily-sync.out")"

jq '.request_id = "onprem.daily.2"' "$WORK_DIR/daily.json" >"$WORK_DIR/daily-2.json"
code="$(post daily-stream "?partial_ui=true" "$WORK_DIR/daily-2.json" --header 'Accept: text/event-stream')"
[ "$code" = 200 ] || fail "streamed report answered $code."
partials="$(grep -c '"stage":"streaming"' "$WORK_DIR/daily-stream.out" || true)"
grep -q '"event":"completed"' "$WORK_DIR/daily-stream.out" || fail "the stream did not complete: $(tail -c 600 "$WORK_DIR/daily-stream.out")"
[ "$partials" -ge 1 ] || fail "the stream carried no partial report."
echo "[onprem]    streamed: $partials partial report(s), then completed"

unauthenticated="$(curl --silent --max-time 5 --output /dev/null --write-out '%{http_code}' "$API/v1/report-generations/$run_id" || true)"
[ "$unauthenticated" = 401 ] || fail "reading the run without the token answered $unauthenticated."
curl --silent "$API/v1/report-generations/$run_id" --header "Authorization: Bearer $TOKEN" >"$WORK_DIR/read-back.json"
jq --exit-status '.status == "completed" and .usage.model_calls == 1 and .usage.input_tokens > 0' \
  "$WORK_DIR/read-back.json" >/dev/null || fail "read back: $(head -c 600 "$WORK_DIR/read-back.json")"
echo "[onprem] 3. without the token 401; with it the run reads back: $(jq -c '{status, usage}' "$WORK_DIR/read-back.json")"

docker exec "$RUN-fake" python -c 'import json, urllib.request; urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:8090/control", data=json.dumps({"mode": "fail"}).encode(), method="POST"))' >/dev/null
calls_before="$(docker exec "$RUN-fake" python -c 'import json, urllib.request; print(json.load(urllib.request.urlopen("http://127.0.0.1:8090/control"))["calls"])')"
jq '.request_id = "onprem.daily.3"' "$WORK_DIR/daily.json" >"$WORK_DIR/daily-3.json"
post daily-fails "" "$WORK_DIR/daily-3.json" >/dev/null
jq --exit-status '.status == "failed" and .error.code == "provider" and .error.retryable == true and .usage.model_calls == 1' \
  "$WORK_DIR/daily-fails.out" >/dev/null || fail "failing provider: $(head -c 600 "$WORK_DIR/daily-fails.out")"
jq '.request_id = "onprem.daily.4"' "$WORK_DIR/daily.json" >"$WORK_DIR/daily-4.json"
post daily-offline "?engine=offline" "$WORK_DIR/daily-4.json" >/dev/null
jq --exit-status '.status == "completed" and .usage.model_calls == 0 and .usage.provider == null' \
  "$WORK_DIR/daily-offline.out" >/dev/null || fail "offline: $(head -c 600 "$WORK_DIR/daily-offline.out")"
calls_after="$(docker exec "$RUN-fake" python -c 'import json, urllib.request; print(json.load(urllib.request.urlopen("http://127.0.0.1:8090/control"))["calls"])')"
[ "$calls_after" = "$((calls_before + 1))" ] || fail "offline reached the provider ($calls_before -> $calls_after calls)."
echo "[onprem] 4. provider failing: live $(jq -c '{status, error: {code: .error.code, retryable: .error.retryable, message: .error.message}}' "$WORK_DIR/daily-fails.out"); offline completed without a call"

docker logs "$RUN-api" >"$WORK_DIR/api.log" 2>&1
if grep -l -- "$KEY" "$WORK_DIR"/*.out "$WORK_DIR"/*.json "$WORK_DIR/api.log" 2>/dev/null; then
  fail "the key appears in the files listed above."
fi
echo "[onprem] 5. the key is in no response and not in the API log ($(wc -l <"$WORK_DIR/api.log" | tr -d ' ') log lines)"
echo "[onprem] passed"
