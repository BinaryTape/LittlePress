#!/usr/bin/env bash
# Assemble a linux/amd64 self-hosted server package (the API image and its installer), without
# publishing it. Runs are kept in the API's memory, so the package has no database.
set -euo pipefail
LP_REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LP_COMMIT="$(git -C "$LP_REPO" rev-parse HEAD)"
LP_SOURCE_DIRTY=false
if [ -n "$(git -C "$LP_REPO" status --porcelain --untracked-files=normal)" ]; then
  LP_SOURCE_DIRTY=true
  [ "${LP_ALLOW_DIRTY_REHEARSAL:-0}" = 1 ] || {
    echo 'Commit the package sources before building. For a local rehearsal only, set LP_ALLOW_DIRTY_REHEARSAL=1; the manifest will record source_dirty=true.' >&2
    exit 1
  }
fi
LP_VERSION="${1:-dev-${LP_COMMIT:0:12}}"
[[ "$LP_VERSION" =~ ^[a-z0-9][a-z0-9._-]{0,79}$ ]] || { echo 'Use a lowercase version label with letters, digits, dots, underscores or hyphens.' >&2; exit 1; }
LP_OUTPUT="${2:-$LP_REPO/build/onprem}"
LP_CLIENT_MANIFEST="${3:-}"
mkdir -p "$LP_OUTPUT"
LP_OUTPUT="$(cd "$LP_OUTPUT" && pwd)"
LP_NAME="littlepress-server-$LP_VERSION-linux-amd64"
LP_PACKAGE="$LP_OUTPUT/$LP_NAME"
for LP_TARGET in "$LP_PACKAGE" "$LP_PACKAGE.tar" "$LP_PACKAGE.tar.sha256"; do
  [ ! -e "$LP_TARGET" ] || { echo "Output already exists: $LP_TARGET. Choose another version or output directory." >&2; exit 1; }
done
command -v jq >/dev/null || { echo 'The package builder requires jq.' >&2; exit 1; }

LP_CLIENT_ROOT=""
LP_CLIENT_MANIFEST_HASH=""
LP_CLIENT_VALIDATION=""

lp_validate_client_artifacts() {
  python3 "$LP_REPO/scripts/release/validate-client-artifacts.py" --repo "$LP_REPO" "$1"
}

lp_require_unchanged_client_batch() {
  local current
  current="$(lp_validate_client_artifacts "$LP_CLIENT_MANIFEST")" || exit 1
  [ "$current" = "$LP_CLIENT_VALIDATION" ] || {
    echo 'The source checkout or client artifact batch changed during package assembly.' >&2
    exit 1
  }
}

if [ -n "$LP_CLIENT_MANIFEST" ]; then
  command -v python3 >/dev/null || { echo 'Client artifact verification requires Python 3.' >&2; exit 1; }
  LP_CLIENT_VALIDATION="$(lp_validate_client_artifacts "$LP_CLIENT_MANIFEST")" || exit 1
  LP_CLIENT_MANIFEST="$(jq -r '.manifest.path' <<<"$LP_CLIENT_VALIDATION")"
  LP_CLIENT_MANIFEST_HASH="$(jq -r '.manifest.sha256' <<<"$LP_CLIENT_VALIDATION")"
  LP_CLIENT_ROOT="$(dirname "$LP_CLIENT_MANIFEST")"
fi
docker info >/dev/null
LP_API_TAG="littlepress-api:onprem-$LP_VERSION-amd64"
docker build --platform linux/amd64 -f "$LP_REPO/server/api/Dockerfile" -t "$LP_API_TAG" "$LP_REPO"
LP_API_ID="$(docker image inspect --format '{{.Id}}' "$LP_API_TAG")"
[ "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$LP_API_ID")" = linux/amd64 ]
mkdir -p "$LP_PACKAGE/images" "$LP_PACKAGE/examples"
COPYFILE_DISABLE=1 tar --no-xattrs -C "$LP_REPO/server/infra/onprem/bundle" --exclude='__pycache__' --exclude='*.pyc' --exclude='.DS_Store' -cf - . | tar -C "$LP_PACKAGE" -xf -
printf 'LP_API_IMAGE=%s\n' "$LP_API_TAG" > "$LP_PACKAGE/images.env"
jq -n --arg version "$LP_VERSION" --arg source "$LP_COMMIT" --argjson dirty "$LP_SOURCE_DIRTY" --arg api_tag "$LP_API_TAG" --arg api_id "$LP_API_ID" \
  '{schema_version:2,version:$version,source_commit:$source,source_dirty:$dirty,build_kind:"rehearsal",platform:"linux/amd64",images:{api:{tag:$api_tag,id:$api_id}}}' > "$LP_PACKAGE/manifest.json"
cp "$LP_REPO/server/api/tests/fixtures/widget-request.json" "$LP_PACKAGE/examples/widget.json"
docker run --rm --interactive --platform linux/amd64 --entrypoint python "$LP_API_TAG" - < "$LP_REPO/scripts/release/onprem/package_examples.py" > "$LP_PACKAGE/examples/report.json"
docker run --rm --platform linux/amd64 --volume "$LP_PACKAGE/examples:/examples:ro" --entrypoint python "$LP_API_TAG" -c 'from pathlib import Path; from littlepress_contracts.contracts import GenerateRequest; from littlepress_generation import ReportGenerationRequest; GenerateRequest.model_validate_json(Path("/examples/widget.json").read_text()); ReportGenerationRequest.model_validate_json(Path("/examples/report.json").read_text()); print("[package] Both examples match the installed request contracts")'
if [ -n "$LP_CLIENT_ROOT" ]; then
  lp_require_unchanged_client_batch
  mkdir -p "$LP_PACKAGE/client/files" "$LP_PACKAGE/examples/web-python-service"
  cp "$LP_CLIENT_MANIFEST" "$LP_PACKAGE/client/client-manifest.json"
  while IFS=$'\t' read -r LP_FILE LP_PATH; do
    cp "$LP_PATH" "$LP_PACKAGE/client/$LP_FILE"
  done < <(jq -r '.artifacts | to_entries[] | [.value.file,.value.path] | @tsv' <<<"$LP_CLIENT_VALIDATION")
  LP_COPIED_VALIDATION="$(lp_validate_client_artifacts "$LP_PACKAGE/client/client-manifest.json")" || exit 1
  [ "$(jq -r '.manifest.sha256' <<<"$LP_COPIED_VALIDATION")" = "$LP_CLIENT_MANIFEST_HASH" ] || {
    echo 'Copied client manifest does not match the verified input.' >&2
    exit 1
  }
  git -C "$LP_REPO" archive --format=tar \
    "$LP_COMMIT":integrations/examples/web-python-service | \
    tar -C "$LP_PACKAGE/examples/web-python-service" -xf -
  # The repository example installs the renderer from npm; the bundle installs its own batch.
  LP_RENDERER_FILE="$(jq -r '.artifacts["renderer-web"].file' <<<"$LP_CLIENT_VALIDATION")"
  python3 "$LP_REPO/scripts/release/onprem/pin_example_renderer.py" \
    "$LP_PACKAGE/examples/web-python-service/frontend" "$LP_PACKAGE/client/$LP_RENDERER_FILE"
  jq --arg manifest 'client/client-manifest.json' --arg sha256 "$LP_CLIENT_MANIFEST_HASH" \
    '. + {client_artifacts:{manifest:$manifest,sha256:$sha256}}' \
    "$LP_PACKAGE/manifest.json" > "$LP_PACKAGE/manifest.json.tmp"
  mv "$LP_PACKAGE/manifest.json.tmp" "$LP_PACKAGE/manifest.json"
fi
docker save --output "$LP_PACKAGE/images/api.tar" "$LP_API_TAG"
# Record each image's identity from the saved archive itself, so the install check does not
# depend on which Docker image store built or loads it: the classic store reports the config
# digest, the containerd store (the default for new Docker 29 installs) the manifest digest.
lp_image_identity() { # lp_image_identity TAR -> "CONFIG_DIGEST MANIFEST_DIGEST"
  local config manifest
  config="$(tar -xOf "$1" manifest.json | jq -r 'if length == 1 then .[0].Config else "" end')"
  manifest="$(tar -xOf "$1" index.json | jq -r 'if (.manifests | length) == 1 then .manifests[0].digest else "" end')"
  [[ "$config" =~ ^blobs/sha256/[a-f0-9]{64}$ && "$manifest" =~ ^sha256:[a-f0-9]{64}$ ]] || {
    echo "Cannot read exactly one image identity from $1 (building needs Docker 25 or later, whose docker save writes index.json)." >&2
    return 1
  }
  printf 'sha256:%s %s\n' "${config#blobs/sha256/}" "$manifest"
}
LP_API_IDENTITY="$(lp_image_identity "$LP_PACKAGE/images/api.tar")"
read -r LP_API_CONFIG LP_API_MANIFEST <<<"$LP_API_IDENTITY"
# The builder's own store reported one of the two; anything else means the archive is not the image.
[[ "$LP_API_ID" == "$LP_API_CONFIG" || "$LP_API_ID" == "$LP_API_MANIFEST" ]] || { echo 'The saved API archive is not the built image.' >&2; exit 1; }
jq --arg api_config "$LP_API_CONFIG" --arg api_manifest "$LP_API_MANIFEST" \
  '.images.api.id = $api_config | .images.api.manifest_digest = $api_manifest' \
  "$LP_PACKAGE/manifest.json" > "$LP_PACKAGE/manifest.json.tmp"
mv "$LP_PACKAGE/manifest.json.tmp" "$LP_PACKAGE/manifest.json"
if [ -n "$LP_CLIENT_ROOT" ]; then
  lp_require_unchanged_client_batch
fi
(
  cd "$LP_PACKAGE"
  find . -type f ! -name SHA256SUMS -print | LC_ALL=C sort | while IFS= read -r LP_FILE; do
    if command -v sha256sum >/dev/null; then sha256sum "$LP_FILE"; else shasum -a 256 "$LP_FILE"; fi
  done > SHA256SUMS
)
COPYFILE_DISABLE=1 tar --no-xattrs -C "$LP_OUTPUT" -cf "$LP_OUTPUT/$LP_NAME.tar" "$LP_NAME"
(
  cd "$LP_OUTPUT"
  if command -v sha256sum >/dev/null; then sha256sum "$LP_NAME.tar"; else shasum -a 256 "$LP_NAME.tar"; fi
) > "$LP_OUTPUT/$LP_NAME.tar.sha256"
printf '[package] %s\n' "$LP_OUTPUT/$LP_NAME.tar"
printf '[package] Built an installation rehearsal only; no registry push, release or customer delivery.\n'
