#!/usr/bin/env bash
# CI job "image" (runs on Linux): build the self-hosted Cloud API image exactly as a customer
# would (server/api/Dockerfile, repository root as the build context), start it with a
# test token, and check that it answers /health, refuses a request without the token, completes one Widget,
# refreshes that Widget's data, and completes one Report with the offline engine. A second container
# with no network at all then compiles one LP-MDX answer whose script blocks the image's own Aegis
# checker passes or refuses, and whose formulas the image's typesetter draws. No model is called
# and nothing is pushed.
#
# Like scripts/ci/android.sh this job has no internal path-based skipping -- the workflow's
# job-level `if:` decides whether it runs at all. Needs a running Docker daemon, curl and jq.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
IMAGE="${1:-littlepress-api:image-smoke}"
TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
# Every container this job starts has its own variable, and the exit trap removes each one, on
# success and on failure. LOG_CONTAINER only chooses whose log a failure prints.
CONTAINER=""
OFFLINE=""
LOG_CONTAINER=""
WORK_DIR="$(mktemp -d)"

cleanup() {
  for container in "$CONTAINER" "$OFFLINE"; do
    if [ -n "$container" ]; then
      docker rm --force "$container" >/dev/null 2>&1 || true
    fi
  done
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT INT TERM

fail() {
  printf '[image] %s\n' "$1" >&2
  local logged="${LOG_CONTAINER:-$CONTAINER}"
  if [ -n "$logged" ]; then
    printf '[image] container log:\n' >&2
    docker logs --tail 80 "$logged" >&2 || true
  fi
  exit 1
}

if ! docker info >/dev/null 2>&1; then
  fail "Docker is not running. Start Docker (Docker Desktop, colima, ...) and run this again."
fi

if [ "$#" -eq 0 ]; then
  echo "[image] docker build -f server/api/Dockerfile"
  build_started=$SECONDS
  if [ -n "${CI_DOCKER_CACHE_DIR:-}" ]; then
    cache_dir="$CI_DOCKER_CACHE_DIR/api"
    cache_new="$CI_DOCKER_CACHE_DIR/api-new"
    rm -rf "$cache_new"
    mkdir -p "$CI_DOCKER_CACHE_DIR"
    cache_args=(--cache-to "type=local,dest=$cache_new,mode=max")
    if [ -d "$cache_dir" ]; then
      cache_args+=(--cache-from "type=local,src=$cache_dir")
    fi
    docker buildx build --load "${cache_args[@]}" \
      -f "$REPO_ROOT/server/api/Dockerfile" -t "$IMAGE" "$REPO_ROOT"
    rm -rf "$cache_dir" && mv "$cache_new" "$cache_dir"
  else
    docker build -f "$REPO_ROOT/server/api/Dockerfile" -t "$IMAGE" "$REPO_ROOT"
  fi
  echo "[image] built in $((SECONDS - build_started))s, $(docker image inspect --format '{{.Size}}' "$IMAGE" | awk '{printf "%d MB", $1 / 1000000}')"
else
  echo "[image] checking the supplied image $IMAGE without rebuilding"
fi

# The image listens on every interface, so without a token it must refuse to start.
refused="$(docker run --rm "$IMAGE" 2>&1 || true)"
case "$refused" in
  *"LITTLEPRESS_TOKEN is not set"*) echo "[image] without LITTLEPRESS_TOKEN the container refuses to start" ;;
  *) printf '%s\n' "$refused" | tail -n 5 >&2; fail "the container started without LITTLEPRESS_TOKEN." ;;
esac

# A random free host port on loopback, so this never collides with a service already running.
CONTAINER="$(docker run --detach --publish 127.0.0.1::8080 \
  --env LITTLEPRESS_TOKEN="$TOKEN" \
  "$IMAGE")"
BASE_URL="http://$(docker port "$CONTAINER" 8080/tcp | head -n 1)"

health_status=""
for _ in $(seq 1 60); do
  health_status="$(curl --silent --max-time 5 --output "$WORK_DIR/health.json" --write-out '%{http_code}' "$BASE_URL/health" || true)"
  [ "$health_status" = "200" ] && break
  if [ "$(docker inspect --format '{{.State.Running}}' "$CONTAINER")" != "true" ]; then
    fail "the container exited before /health answered."
  fi
  sleep 0.5
done
[ "$health_status" = "200" ] || fail "/health did not return 200 within 30s (last: ${health_status:-no answer})."
echo "[image] GET /health -> 200 $(cat "$WORK_DIR/health.json")"
unauthenticated="$(curl --silent --max-time 5 --output /dev/null --write-out '%{http_code}' "$BASE_URL/v1/catalogs" || true)"
[ "$unauthenticated" = "401" ] || fail "GET /v1/catalogs without the token answered ${unauthenticated:-nothing}, not 401."
echo "[image] GET /v1/catalogs without the token -> 401"

# generate <name> <path> <body file>: one offline generation that must come back completed.
generate() {
  local name="$1" path="$2" body="$3" code
  # A hung service fails here, with its log, instead of hanging until the job times out.
  code="$(curl --silent --max-time 120 --output "$WORK_DIR/$name.json" --write-out '%{http_code}' \
    --request POST "$BASE_URL$path?engine=offline" \
    --header "Authorization: Bearer $TOKEN" \
    --header "Idempotency-Key: image-smoke-$name" \
    --header 'content-type: application/json' \
    --data @"$body" || true)"
  if [ "${code:-000}" = "000" ]; then
    fail "POST $path got no HTTP answer (no connection, or none within 120s)."
  fi
  if [ "$code" != "200" ] || ! jq --exit-status '.status == "completed"' "$WORK_DIR/$name.json" >/dev/null 2>&1; then
    printf '[image] POST %s answered %s:\n' "$path" "$code" >&2
    head -c 2000 "$WORK_DIR/$name.json" >&2 || true
    printf '\n' >&2
    fail "POST $path did not complete."
  fi
  echo "[image] POST $path -> 200 completed"
}

widget_request="$REPO_ROOT/server/api/tests/fixtures/widget-request.json"
generate widget /v1/widget-generations "$widget_request"

# A Widget stores the plan version that its projection follows. Refresh it once to prove a
# sourceless image accepts that compatible stored plan and can produce the next revision.
widget_run_id="$(jq -r .run_id "$WORK_DIR/widget.json")"
widget_revision="$(jq -r .artifact.revision "$WORK_DIR/widget.json")"
jq '.data.status = "resolved" | {data: .data}' \
  "$widget_request" >"$WORK_DIR/widget-update-request.json"
code="$(curl --silent --max-time 120 --output "$WORK_DIR/widget-update.json" --write-out '%{http_code}' \
  --request POST "$BASE_URL/v1/widget-generations/$widget_run_id/data-updates" \
  --header "Authorization: Bearer $TOKEN" \
  --header 'content-type: application/json' \
  --data @"$WORK_DIR/widget-update-request.json" || true)"
if [ "$code" != "200" ] || ! jq --exit-status --argjson previous "$widget_revision" \
  '.revision > $previous and (.messages | length) == 1' "$WORK_DIR/widget-update.json" >/dev/null 2>&1; then
  printf '[image] Widget refresh answered %s:\n' "$code" >&2
  head -c 2000 "$WORK_DIR/widget-update.json" >&2 || true
  printf '\n' >&2
  fail "the completed Widget could not refresh."
fi
echo "[image] POST /v1/widget-generations/$widget_run_id/data-updates -> 200 refreshed"

cat >"$WORK_DIR/report-request.json" <<'JSON'
{"contract_version":"1.0","request_id":"image-smoke-report","question":"How did each channel do yesterday?","locale":"en","data":[{"tool":"get_channel_metrics","arguments":{"date":"2026-10-11"},"result":[{"channel":"Search","leads":340},{"channel":"Social","leads":210}]}]}
JSON
generate report /v1/report-generations "$WORK_DIR/report-request.json"

# An LP-MDX answer with script blocks, compiled by a container with no network: the Aegis UI
# checker in the image checks each block in a child process. A program it passes comes back as an
# LPAegisBlock_Default with its compiled bytes in `scripts`; a broken one shows its fallback text.
OFFLINE="$(docker run --detach --network none --env LITTLEPRESS_TOKEN="$TOKEN" "$IMAGE")"
cat >"$WORK_DIR/answer-smoke.py" <<'PY'
import base64, hashlib, json, os, time, urllib.error, urllib.request

BASE = "http://127.0.0.1:8080"
for _ in range(60):
    try:
        urllib.request.urlopen(BASE + "/health", timeout=5)
        break
    except (urllib.error.URLError, OSError):
        time.sleep(0.5)
answer = """A counter and a dot:

<script-block fallback="A button that counts taps.">
function App() {
  const [count, setCount] = useState(0);
  return <Button onClick={() => setCount(count + 1)}>{`Tapped ${count} times`}</Button>;
}
</script-block>

<svg viewBox="0 0 10 10"><title>A dot</title><circle cx="5" cy="5" r="4"/></svg>

<script-block fallback="A chart that could not be drawn.">
function App() { return <div>{ }
</script-block>
"""
body = {"contract_version": "1.0", "request_id": "image-smoke-answer", "surface_id": "image_smoke", "revision": 1,
        "answer": answer, "done": True, "locale": "en", "format": "lp-mdx"}
request = urllib.request.Request(BASE + "/v1/answers/compile", data=json.dumps(body).encode(), method="POST", headers={
    "Authorization": "Bearer " + os.environ["LITTLEPRESS_TOKEN"], "content-type": "application/json"})
artifact = json.load(urllib.request.urlopen(request, timeout=120))
components = artifact["messages"][0]["createSurface"]["components"]
blocks = [component for component in components if component["component"] == "LPAegisBlock_Default"]
assert [block["fallback"]["text"] for block in blocks] == ["A button that counts taps.", "A dot"], blocks
scripts = artifact.get("scripts") or []
assert [{key: script[key] for key in ("asset_key", "media_type", "size_bytes", "sha256")} for script in scripts] == [
    block["artifact"]["source"] for block in blocks], scripts
for script in scripts:
    program = base64.b64decode(script["content_base64"])
    assert hashlib.sha256(program).hexdigest() == script["sha256"] and b"__lpMount" in program
assert [item["code"] for item in artifact.get("diagnostics", [])] == ["script_invalid"], artifact.get("diagnostics")
assert "A chart that could not be drawn." in json.dumps(components)
print(f"{len(blocks)} Aegis blocks, {len(scripts)} scripts, 1 block shown as its fallback", end="; ")

# One block formula and one inline formula with CJK text, typeset by the image's RaTeX worker with
# its own Noto Sans CJK font: both come back as outlines whose glyphs are all in the dictionary.
body.update(request_id="image-smoke-math", surface_id="image_smoke_math",
            answer="The area $\\text{面积}=\\pi r^2$ grows with $r$.\n\n$$\nx=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}\n$$\n")
request = urllib.request.Request(BASE + "/v1/answers/compile", data=json.dumps(body).encode(), method="POST", headers={
    "Authorization": "Bearer " + os.environ["LITTLEPRESS_TOKEN"], "content-type": "application/json"})
artifact = json.load(urllib.request.urlopen(request, timeout=120))
create = artifact["messages"][0]["createSurface"]
glyphs = create["dataModel"]["answer"]["glyphs"]
block = next(component for component in create["components"] if component["component"] == "LPMath_Default")
inline = [span["math"] for component in create["components"] for span in component.get("content", []) if "math" in span]
assert [formula["tex"] for formula in inline] == ["\\text{面积}=\\pi r^2", "r"], inline
assert not artifact.get("diagnostics"), artifact.get("diagnostics")
for geometry in [block["geometry"], *(formula["geometry"] for formula in inline)]:
    assert geometry["width"] > 0 and geometry["paths"], geometry
    named = [element.split(" ")[1] for element in geometry["paths"].split("|") if element.startswith("g ")]
    assert named and all(name in glyphs for name in named), named
assert any(name.startswith("CJK-") for name in glyphs), sorted(glyphs)
print(f"1 block and {len(inline)} inline formulas typeset, {len(glyphs)} glyphs")
PY
smoke="$(docker exec --interactive "$OFFLINE" python - <"$WORK_DIR/answer-smoke.py" 2>&1)" || {
  printf '%s\n' "$smoke" >&2
  LOG_CONTAINER="$OFFLINE"
  fail "the offline container could not compile an LP-MDX answer with script blocks and formulas."
}
echo "[image] POST /v1/answers/compile with --network none -> $smoke"
