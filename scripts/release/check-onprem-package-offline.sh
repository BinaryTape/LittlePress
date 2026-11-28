#!/usr/bin/env bash
# Exercise one on-prem tar archive with no application source and no network path.
set -euo pipefail

fail() {
  printf '[onprem-offline] FAILED: %s\n' "$*" >&2
  exit 1
}

need() {
  command -v "$1" >/dev/null 2>&1 || fail "Required command '$1' was not found."
}

record() {
  printf '%s=%s\n' "$1" "$2" >>"$LP_EVIDENCE/acceptance.txt"
}

elapsed() {
  local label="$1" started="$2"
  record "duration_${label}_seconds" "$(( $(date +%s) - started ))"
}

disk_measure() {
  local label="$1" bytes
  bytes="$(du -sb "$LP_STATE" | awk '{print $1}')"
  record "docker_state_${label}_bytes" "$bytes"
  if ((bytes > LP_PEAK_BYTES)); then LP_PEAK_BYTES="$bytes"; fi
}

prepare_config() {
  local package="$1"
  mkdir -p "$package/config"
  cp "$package/templates/instance.env" "$package/config/instance.env"
}

run_as_installer() {
  setpriv --reuid="$LP_INSTALLER_UID" --regid="$LP_INSTALLER_GID" --clear-groups \
    env HOME="$LP_INSTALLER_HOME" DOCKER_HOST="$DOCKER_HOST" DOCKER_CONFIG="$DOCKER_CONFIG" \
    PATH="$PATH" "$@"
}

compose_as_installer() {
  run_as_installer docker compose \
    --project-name littlepress-onprem \
    --env-file "$LP_PACKAGE/images.env" \
    --env-file "$LP_PACKAGE/config/instance.env" \
    --file "$LP_PACKAGE/docker-compose.yml" "$@"
}

wait_for_socket() {
  local socket="$1" process="$2" label="$3"
  for _ in $(seq 1 120); do
    [[ -S "$socket" ]] && return
    kill -0 "$process" 2>/dev/null || fail "$label exited before creating its socket."
    sleep 0.25
  done
  fail "$label did not create its socket within 30 seconds."
}

wait_for_docker() {
  for _ in $(seq 1 120); do
    docker info >/dev/null 2>&1 && return
    kill -0 "$LP_DOCKER_PID" 2>/dev/null || fail "the isolated Docker daemon exited before it became ready."
    sleep 0.5
  done
  fail "the isolated Docker daemon did not become ready within 60 seconds."
}

inner_cleanup() {
  set +e
  if [[ -n "${LP_PACKAGE:-}" && -x "${LP_PACKAGE:-}/littlepress" ]]; then
    (cd "$LP_PACKAGE" && run_as_installer ./littlepress stop) >/dev/null 2>&1
  fi
  [[ -z "${LP_DOCKER_PID:-}" ]] || kill "$LP_DOCKER_PID" >/dev/null 2>&1
  [[ -z "${LP_CONTAINERD_PID:-}" ]] || kill "$LP_CONTAINERD_PID" >/dev/null 2>&1
  [[ -z "${LP_DOCKER_PID:-}" ]] || wait "$LP_DOCKER_PID" >/dev/null 2>&1
  [[ -z "${LP_CONTAINERD_PID:-}" ]] || wait "$LP_CONTAINERD_PID" >/dev/null 2>&1
}

run_inner() {
  [[ "$(id -u)" == 0 ]] || fail "the namespace controller must run as root."
  trap inner_cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM

  mount --make-rprivate /
  ip link set lo up
  mapfile -t interfaces < <(ip -o link show up | awk -F': ' '{sub(/@.*/, "", $2); print $2}' | LC_ALL=C sort)
  [[ "${interfaces[*]}" == lo ]] || fail "the isolated namespace started with interfaces other than loopback: ${interfaces[*]}."
  [[ -z "$(ip route show default)" ]] || fail "the isolated namespace has an external default route."
  if ip route get 1.1.1.1 >/dev/null 2>&1; then
    fail "the isolated namespace can route to an external numeric address."
  fi
  record network_namespace_initial_interfaces lo
  record network_namespace_external_route absent

  # Hide the host sockets inside this mount namespace. The acceptance daemon uses only the
  # fresh sockets under LP_STATE/run.
  for host_socket in /var/run/docker.sock /run/containerd/containerd.sock; do
    if [[ -e "$host_socket" ]]; then mount --bind /dev/null "$host_socket"; fi
  done

  mkdir -p \
    "$LP_STATE/containerd-root" "$LP_STATE/containerd-state" \
    "$LP_STATE/docker-data" "$LP_STATE/docker-exec" "$LP_STATE/run" \
    "$LP_INSTALLER_HOME" "$DOCKER_CONFIG" "$LP_WORK/extracted"
  chmod 0711 "$LP_WORK" "$LP_STATE" "$LP_STATE/run"
  chown -R "$LP_INSTALLER_UID:$LP_INSTALLER_GID" "$LP_INSTALLER_HOME" "$DOCKER_CONFIG"

  containerd \
    --address "$LP_STATE/run/containerd.sock" \
    --root "$LP_STATE/containerd-root" \
    --state "$LP_STATE/containerd-state" \
    >"$LP_STATE/containerd.log" 2>&1 &
  LP_CONTAINERD_PID=$!
  wait_for_socket "$LP_STATE/run/containerd.sock" "$LP_CONTAINERD_PID" containerd

  dockerd \
    --host "unix://$LP_STATE/run/docker.sock" \
    --data-root "$LP_STATE/docker-data" \
    --exec-root "$LP_STATE/docker-exec" \
    --exec-opt native.cgroupdriver=cgroupfs \
    --pidfile "$LP_STATE/run/dockerd.pid" \
    --containerd "$LP_STATE/run/containerd.sock" \
    --containerd-namespace littlepress-moby \
    --containerd-plugins-namespace littlepress-plugins \
    --feature "containerd-snapshotter=$([[ "$LP_IMAGE_STORE" == containerd ]] && echo true || echo false)" \
    >"$LP_STATE/dockerd.log" 2>&1 &
  LP_DOCKER_PID=$!
  wait_for_socket "$LP_STATE/run/docker.sock" "$LP_DOCKER_PID" dockerd
  chmod 0666 "$LP_STATE/run/docker.sock"
  export DOCKER_HOST="unix://$LP_STATE/run/docker.sock"
  wait_for_docker

  record docker_host "$DOCKER_HOST"
  record docker_version "$(docker version --format '{{.Server.Version}}')"
  record image_store "$LP_IMAGE_STORE"
  # Prove the requested store is the one in use, so a pass is not silently on the other store.
  local driver_status
  driver_status="$(docker info --format '{{json .DriverStatus}}')"
  if [[ "$LP_IMAGE_STORE" == containerd ]]; then
    [[ "$driver_status" == *io.containerd.snapshotter* ]] || fail "the isolated daemon is not using the containerd image store."
  else
    [[ "$driver_status" != *io.containerd.snapshotter* ]] || fail "the isolated daemon is not using the classic image store."
  fi
  record compose_version "$(docker compose version --short)"
  record containerd_version "$(containerd --version | awk '{print $3}')"
  [[ "$(docker image ls --quiet | wc -l | tr -d ' ')" == 0 ]] || fail "the isolated daemon did not start with an empty image store."
  [[ "$(docker container ls --all --quiet | wc -l | tr -d ' ')" == 0 ]] || fail "the isolated daemon did not start with an empty container store."
  [[ "$(docker volume ls --quiet | wc -l | tr -d ' ')" == 0 ]] || fail "the isolated daemon did not start with an empty volume store."
  record initial_images 0
  record initial_containers 0
  record initial_volumes 0

  local pull_log="$LP_STATE/external-pull.log"
  local pull_probe_image="docker.io/library/alpine:3.21"
  if timeout 20 docker pull "$pull_probe_image" >"$pull_log" 2>&1; then
    fail "the isolated daemon unexpectedly pulled a public image."
  fi
  [[ -z "$(docker image ls --quiet "$pull_probe_image")" ]] || fail "the external probe created an image."
  record daemon_external_pull blocked

  local checksum_started
  checksum_started="$(date +%s)"
  local expected actual
  expected="$(awk 'NR == 1 {print $1}' "$LP_SHA_FILE")"
  [[ "$expected" =~ ^[a-f0-9]{64}$ ]] || fail "the tar checksum sidecar is invalid."
  actual="$(sha256sum "$LP_TAR_FILE" | awk '{print $1}')"
  [[ "$actual" == "$expected" ]] || fail "the tar archive does not match its checksum sidecar."
  elapsed checksum "$checksum_started"
  record archive_sha256 "$actual"
  record archive_bytes "$(stat --format '%s' "$LP_TAR_FILE")"

  local top="" member member_top
  while IFS= read -r member; do
    [[ "$member" != /* && "$member" != ../* && "$member" != */../* ]] || fail "the tar archive contains an unsafe path."
    member_top="${member%%/*}"
    [[ -n "$member_top" ]] || continue
    if [[ -z "$top" ]]; then top="$member_top"; else [[ "$member_top" == "$top" ]] || fail "the tar archive contains more than one top-level directory."; fi
  done < <(tar -tf "$LP_TAR_FILE")
  [[ "$top" =~ ^littlepress-server-[a-z0-9._-]+-linux-amd64$ ]] || fail "the tar archive has an unexpected package directory."
  if tar -tvf "$LP_TAR_FILE" | awk '$1 ~ /^[lh]/ {found=1} END {exit !found}'; then
    fail "the tar archive must not contain symbolic or hard links."
  fi
  tar --extract --file "$LP_TAR_FILE" --directory "$LP_WORK/extracted" --no-same-owner --no-same-permissions
  LP_PACKAGE="$LP_WORK/extracted/$top"
  [[ -x "$LP_PACKAGE/littlepress" ]] || chmod u+x "$LP_PACKAGE/littlepress"
  chown -R "$LP_INSTALLER_UID:$LP_INSTALLER_GID" "$LP_PACKAGE"

  jq --exit-status '
    .schema_version == 2 and .platform == "linux/amd64" and
    (.version | type == "string" and length > 0) and
    (.source_commit | test("^[a-f0-9]{40}$")) and
    (.images | keys == ["api"]) and
    (.images.api.tag | type == "string" and length > 0) and
    (.images.api.id | test("^sha256:[a-f0-9]{64}$")) and
    (.images.api.manifest_digest | test("^sha256:[a-f0-9]{64}$"))
  ' "$LP_PACKAGE/manifest.json" >/dev/null || fail "manifest.json does not describe one fixed linux/amd64 package."
  mapfile -t image_lines < <(grep -v '^$' "$LP_PACKAGE/images.env")
  [[ "${#image_lines[@]}" == 1 && "${image_lines[0]}" == LP_API_IMAGE=* ]] || fail "images.env must contain exactly the API image tag."
  local api_tag="${image_lines[0]#LP_API_IMAGE=}"
  [[ "$api_tag" == "$(jq -r '.images.api.tag' "$LP_PACKAGE/manifest.json")" ]] || fail "the API tag differs between images.env and manifest.json."
  [[ ! -e "$LP_PACKAGE/images/postgres.tar" ]] || fail "the package still ships a database image."
  cp "$LP_PACKAGE/manifest.json" "$LP_EVIDENCE/manifest.json"

  prepare_config "$LP_PACKAGE"
  chown -R "$LP_INSTALLER_UID:$LP_INSTALLER_GID" "$LP_PACKAGE/config"
  local started
  started="$(date +%s)"
  (cd "$LP_PACKAGE" && run_as_installer ./littlepress install)
  elapsed install "$started"
  disk_measure after_install
  # The classic image store reports the config digest (`id`), the containerd store the manifest digest.
  local expected_key=id
  [[ "$LP_IMAGE_STORE" == containerd ]] && expected_key=manifest_digest
  [[ "$(docker image inspect --format '{{.Id}}' "$api_tag")" == "$(jq -r ".images.api.$expected_key" "$LP_PACKAGE/manifest.json")" ]] || fail "the loaded API image ID differs from the manifest's $expected_key."
  [[ "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$api_tag")" == linux/amd64 ]] || fail "the loaded API image is not linux/amd64."
  [[ "$(docker volume ls --quiet | wc -l | tr -d ' ')" == 0 ]] || fail "the package created a data volume."
  record api_image_id "$(jq -r '.images.api.id' "$LP_PACKAGE/manifest.json")"
  record api_image_uncompressed_bytes "$(docker image inspect --format '{{.Size}}' "$api_tag")"

  started="$(date +%s)"
  (cd "$LP_PACKAGE" && run_as_installer ./littlepress check)
  elapsed check "$started"
  disk_measure after_check
  jq --exit-status '.widget.usage.model_calls == 0 and .report.usage.model_calls == 0' \
    "$LP_PACKAGE/checks/result.json" >/dev/null || fail "the package check was not fully offline."
  record offline_model_calls 0
  cp "$LP_PACKAGE/checks/result.json" "$LP_EVIDENCE/result-initial.json"

  # Every route but /health needs the token; the published port is loopback only.
  [[ "$(curl --silent --max-time 5 --output /dev/null --write-out '%{http_code}' http://127.0.0.1:8080/v1/catalogs)" == 401 ]] || \
    fail "the API answered /v1/catalogs without the token."
  record unauthenticated_read refused

  # Runs live in the API's memory, so a restart starts empty; the service itself must come back.
  local api_before
  api_before="$(compose_as_installer ps --quiet api)"
  started="$(date +%s)"
  (cd "$LP_PACKAGE" && run_as_installer ./littlepress start)
  elapsed restart "$started"
  [[ "$(compose_as_installer ps --quiet api)" != "$api_before" ]] || fail "start did not recreate the API container."
  record api_recreated passed

  # A numeric target avoids DNS and HTTP authentication. The namespace has no upstream
  # route, so this checks the running API container rather than only the installer shell.
  compose_as_installer exec --no-TTY api python - <<'PY'
import errno
import socket

try:
    socket.create_connection(("1.1.1.1", 80), timeout=3)
except OSError as exc:
    if isinstance(exc, socket.gaierror) or exc.errno not in {
        None,
        errno.ENETUNREACH,
        errno.EHOSTUNREACH,
        errno.ETIMEDOUT,
    }:
        raise
else:
    raise SystemExit("the API container reached an external numeric address")
PY
  record api_container_external_numeric_probe blocked

  local token="$LP_PACKAGE/secrets/LITTLEPRESS_TOKEN"
  local token_backup="$LP_PACKAGE/secrets/.LITTLEPRESS_TOKEN.missing"
  run_as_installer mv "$token" "$token_backup"
  if (cd "$LP_PACKAGE" && run_as_installer ./littlepress export-credential "$LP_INSTALLER_HOME/missing.token") >"$LP_STATE/missing-token.log" 2>&1; then
    fail "exporting a missing token unexpectedly succeeded."
  fi
  grep -F "recover token" "$LP_STATE/missing-token.log" >/dev/null || fail "the missing token error did not explain recovery."
  rm -f "$token_backup"
  (cd "$LP_PACKAGE" && run_as_installer ./littlepress recover token)
  record missing_token_recovery passed

  run_as_installer chmod 000 "$token"
  if (cd "$LP_PACKAGE" && run_as_installer ./littlepress export-credential "$LP_INSTALLER_HOME/unreadable.token") >"$LP_STATE/unreadable-token.log" 2>&1; then
    fail "exporting an unreadable token unexpectedly succeeded."
  fi
  grep -F "recover token" "$LP_STATE/unreadable-token.log" >/dev/null || fail "the unreadable token error did not explain recovery."
  (cd "$LP_PACKAGE" && run_as_installer ./littlepress recover token)
  (cd "$LP_PACKAGE" && run_as_installer ./littlepress export-credential "$LP_INSTALLER_HOME/recovered.token")
  [[ "$(stat --format '%a' "$LP_INSTALLER_HOME/recovered.token")" == 600 ]] || fail "the recovered exported token is not mode 0600."
  rm -f "$LP_INSTALLER_HOME/recovered.token"
  record unreadable_token_recovery passed

  (cd "$LP_PACKAGE" && run_as_installer ./littlepress check)
  cp "$LP_PACKAGE/checks/result.json" "$LP_EVIDENCE/result-after-recovery.json"
  disk_measure final
  record docker_state_peak_bytes "$LP_PEAK_BYTES"
  record docker_free_bytes_final "$(df --output=avail -B1 "$LP_STATE" | tail -n 1 | tr -d ' ')"
  record finished_at "$(date --utc +%Y-%m-%dT%H:%M:%SZ)"
  record result passed
  printf '[onprem-offline] passed\n'
}

run_outer() {
  [[ $# == 3 ]] || fail "Usage: [LP_IMAGE_STORE=classic|containerd] $0 PACKAGE.tar PACKAGE.tar.sha256 EVIDENCE_DIR"
  LP_IMAGE_STORE="${LP_IMAGE_STORE:-classic}"
  [[ "$LP_IMAGE_STORE" == classic || "$LP_IMAGE_STORE" == containerd ]] || fail "LP_IMAGE_STORE must be classic or containerd."
  [[ "$(uname -s)" == Linux ]] || fail "this acceptance requires Linux namespaces."
  [[ -f "$1" && "$1" == *.tar ]] || fail "the first argument must be one tar archive, not an extracted directory."
  [[ -f "$2" ]] || fail "the checksum sidecar is missing."
  for command in awk containerd curl date df docker dockerd du find grep ip jq mount setpriv sha256sum stat tar timeout unshare; do need "$command"; done
  docker compose version >/dev/null 2>&1 || fail "Docker Compose v2 is required."
  [[ "$(uname -m)" == x86_64 ]] || fail "the authoritative acceptance requires an x86_64 host."
  [[ -r /proc/sys/user/max_net_namespaces ]] || fail "Linux network namespaces are unavailable."

  LP_TAR_FILE="$(readlink -f "$1")"
  LP_SHA_FILE="$(readlink -f "$2")"
  LP_EVIDENCE="$(mkdir -p "$3" && readlink -f "$3")"
  LP_WORK="$(mktemp -d /tmp/littlepress-onprem-offline.XXXXXX)"
  trap 'rm -rf "$LP_WORK"' EXIT
  LP_STATE="$LP_WORK/state"
  LP_INSTALLER_UID="${SUDO_UID:-$(id -u)}"
  LP_INSTALLER_GID="${SUDO_GID:-$(id -g)}"
  LP_INSTALLER_HOME="$LP_WORK/installer-home"
  DOCKER_CONFIG="$LP_WORK/docker-config"
  mkdir -p "$LP_STATE" "$LP_EVIDENCE"
  : >"$LP_EVIDENCE/acceptance.txt"
  record started_at "$(date --utc +%Y-%m-%dT%H:%M:%SZ)"
  record os "$(. /etc/os-release && printf '%s' "$PRETTY_NAME")"
  record kernel "$(uname -r)"
  record architecture "$(uname -m)"
  record host_docker_cli "$(docker --version | sed 's/,.*//')"
  record host_compose "$(docker compose version --short)"
  record free_bytes_initial "$(df --output=avail -B1 "$LP_WORK" | tail -n 1 | tr -d ' ')"

  export LP_TAR_FILE LP_SHA_FILE LP_EVIDENCE LP_WORK LP_STATE LP_INSTALLER_UID LP_INSTALLER_GID LP_INSTALLER_HOME DOCKER_CONFIG LP_IMAGE_STORE
  set +e
  unshare --mount --net --pid --fork --kill-child --mount-proc "$0" --inner
  local status=$?
  set -e
  chown -R "$LP_INSTALLER_UID:$LP_INSTALLER_GID" "$LP_EVIDENCE" 2>/dev/null || true
  return "$status"
}

LP_PEAK_BYTES=0
LP_CONTAINERD_PID=""
LP_DOCKER_PID=""
LP_PACKAGE=""

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  if [[ "${1:-}" == --inner ]]; then
    shift
    run_inner "$@"
  else
    run_outer "$@"
  fi
fi
