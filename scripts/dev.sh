#!/usr/bin/env bash
# Starts the local studio from this checkout, in one terminal: the Cloud API (generation), the
# Playground web (with the docs), the Playground service, the Atlas data service, the website and,
# on a Mac, the Compose and SwiftUI preview workers. No database and no sign-in: the services that
# check the studio token get the same LITTLEPRESS_TOKEN (yours if exported, otherwise a new random
# one for this run), and every service listens on 127.0.0.1 only. Open the printed Playground
# address directly; the terminal also prints the token for Demo Apps or Portless.
# Ctrl-C stops all of them.
#
#   ./scripts/dev.sh               isolated services on loopback HTTP
#   ./scripts/dev.sh --portless    named HTTP routes and worktree directory
#   ./scripts/dev.sh --preview     compatibility name for a preview instance
#   ./scripts/dev.sh --list        inspect this repository without starting services
#   ./scripts/dev.sh --no-native   skip the two native preview workers
#   ./scripts/dev.sh --no-website  skip the marketing website dev server
#   ./scripts/dev.sh --client-manifest /path/to/client-manifest.json \
#     --artifact-repo /path/to/clean/source-checkout
#                                       install one already-built client artifact batch
set -euo pipefail

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
tools_python=$(uv python find "$(cat "$REPO_ROOT/.python-version")")

original_args=("$@")
native=1
website=1
client_manifest=""
artifact_repo=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --preview) shift ;;
    --portless) shift ;;
    --list) exec "$tools_python" "$SCRIPT_DIR/dev/dev-services.py" run --list ;;
    --help|-h) printf 'Usage: %s [--preview] [--portless] [--no-native] [--no-website] [--list] [--client-manifest PATH --artifact-repo PATH]\n' "$0"; exit 0 ;;
    --no-native) native=0; shift ;;
    --no-website) website=0; shift ;;
    --client-manifest)
      [[ $# -ge 2 && -n "$2" ]] || { printf '%s requires a path.\n' "$1" >&2; exit 2; }
      client_manifest="$2"
      shift 2
      ;;
    --artifact-repo)
      [[ $# -ge 2 && -n "$2" ]] || { printf '%s requires a path.\n' "$1" >&2; exit 2; }
      artifact_repo="$2"
      shift 2
      ;;
    *) printf 'Usage: %s [--preview] [--portless] [--no-native] [--no-website] [--list] [--client-manifest PATH --artifact-repo PATH]\n' "$0" >&2; exit 2 ;;
  esac
done
if [[ -n "$client_manifest" && -z "$artifact_repo" ]] || [[ -z "$client_manifest" && -n "$artifact_repo" ]]; then
  printf '%s\n' '--client-manifest and --artifact-repo must be provided together.' >&2
  exit 2
fi
[ "$(uname -s)" = Darwin ] || native=0

# The supervisor locks this checkout before any installation or build writes.
if [[ "${LITTLEPRESS_DEV_MANAGED:-}" != 1 ]]; then
  # `${a[@]+...}` keeps an empty argument list working under `set -u` in macOS's bash 3.2.
  exec "$tools_python" "$SCRIPT_DIR/dev/dev-services.py" run -- ${original_args[@]+"${original_args[@]}"}
fi

artifact_python=""
if [[ -z "$client_manifest" ]]; then
  artifact_runtime="$REPO_ROOT/build/playground-artifact-runtime"
  for provenance_file in \
    validated-manifest.json \
    python-provenance.json \
    web-provenance.json; do
    provenance_path="$artifact_runtime/$provenance_file"
    [[ ! -e "$provenance_path" ]] || rm "$provenance_path"
  done
  # Normal development still consumes packages, so prepare the local tarballs when stale
  # before verifying and syncing the frozen Playground install.
  stamp_tool="$SCRIPT_DIR/ci/check-build-stamp.py"
  "$SCRIPT_DIR/release/pack-renderer-web.sh" --if-stale >/dev/null
  "$SCRIPT_DIR/release/pack-contracts-web.sh" --if-stale >/dev/null
  "$SCRIPT_DIR/release/pack-aegis-runtime.sh" --if-stale >/dev/null
  "$tools_python" "$SCRIPT_DIR/ci/verify-playground-install.py"
  node_key="node=$(node -v)"
  playground_install_stamp="$REPO_ROOT/playground/web/node_modules/.littlepress-install.stamp"
  playground_install_args=(
    --input "$REPO_ROOT/playground/web/package.json"
    --input "$REPO_ROOT/playground/web/pnpm-lock.yaml"
    --input "$REPO_ROOT/playground/web/pnpm-workspace.yaml"
    --input "$REPO_ROOT/playground/web/packages/playground-contracts/package.json"
    --input "$REPO_ROOT/build/packages/littlepress-web-1.2.0.tgz"
    --input "$REPO_ROOT/build/packages/littlepress-contracts-1.2.0.tgz"
    --input "$REPO_ROOT/build/packages/littlepress-aegis-1.2.0.tgz"
    --extra-key "$node_key"
    --output "$REPO_ROOT/playground/web/node_modules/.modules.yaml"
    --output "$REPO_ROOT/playground/web/node_modules/.pnpm/lock.yaml"
    --output "$REPO_ROOT/playground/web/node_modules/@littlepress/web/package.json"
    --output "$REPO_ROOT/playground/web/node_modules/@littlepress/contracts/package.json"
    --output "$REPO_ROOT/playground/web/node_modules/@littlepress/aegis/package.json"
  )
  if ! "$tools_python" "$stamp_tool" check --stamp "$playground_install_stamp" "${playground_install_args[@]}"; then
    playground_install_digest="$("$tools_python" "$stamp_tool" hash-inputs "${playground_install_args[@]}")"
    CI=true corepack pnpm --dir "$REPO_ROOT/playground/web" install --frozen-lockfile --force
    "$tools_python" "$stamp_tool" write --stamp "$playground_install_stamp" --input-digest "$playground_install_digest" "${playground_install_args[@]}"
  fi
  # Aegis Live checks every generated program with this checker; rebuilt only when its sources changed.
  "$REPO_ROOT/generation/aegis-check/scripts/build.sh"
else
  command -v jq >/dev/null 2>&1 || { printf 'jq is required for --client-manifest.\n' >&2; exit 1; }
  manifest_dir=$(CDPATH= cd -- "$(dirname -- "$client_manifest")" && pwd -P)
  client_manifest="$manifest_dir/$(basename -- "$client_manifest")"
  [[ -f "$client_manifest" ]] || { printf 'Client manifest not found: %s\n' "$client_manifest" >&2; exit 1; }
  artifact_repo_input="$artifact_repo"
  artifact_repo=$(CDPATH= cd -- "$artifact_repo_input" && pwd -P) || {
    printf 'Artifact source checkout not found: %s\n' "$artifact_repo_input" >&2
    exit 1
  }
  git -C "$artifact_repo" rev-parse --show-toplevel >/dev/null 2>&1 || {
    printf 'Artifact source checkout is not a Git repository: %s\n' "$artifact_repo" >&2
    exit 1
  }
  validator="$artifact_repo/scripts/release/validate-client-artifacts.py"
  [[ -f "$validator" ]] || { printf 'Artifact validator not found: %s\n' "$validator" >&2; exit 1; }
  validation_json=$(
    "$tools_python" "$validator" --repo "$artifact_repo" "$client_manifest"
  )
  printf '%s\n' "$validation_json" | jq -e '.manifest.source_commit and .artifacts["foundation-wheel"] and .artifacts["python-sdk-wheel"] and .artifacts["typescript-contracts"] and .artifacts["renderer-web"]' >/dev/null
  source_commit=$(printf '%s\n' "$validation_json" | jq -er '.manifest.source_commit')
  "$tools_python" "$SCRIPT_DIR/ci/verify-playground-install.py" \
    --runtime-repo "$REPO_ROOT" \
    --source-commit "$source_commit"

  artifact_runtime="$REPO_ROOT/build/playground-artifact-runtime"
  package_stage="$REPO_ROOT/build/packages"
  wheel_stage="$artifact_runtime/wheels"
  mkdir -p "$package_stage" "$wheel_stage"

  sha256_file() {
    if command -v sha256sum >/dev/null 2>&1; then
      sha256sum "$1" | awk '{print $1}'
    else
      shasum -a 256 "$1" | awk '{print $1}'
    fi
  }

  copy_validated_artifact() {
    local role="$1" target="$2" source expected actual copied temporary
    source=$(printf '%s\n' "$validation_json" | jq -er --arg role "$role" '.artifacts[$role].path')
    expected=$(printf '%s\n' "$validation_json" | jq -er --arg role "$role" '.artifacts[$role].sha256')
    actual=$(sha256_file "$source")
    [[ "$actual" == "$expected" ]] || { printf '%s changed after validation.\n' "$role" >&2; exit 1; }
    temporary="$target.tmp.$$"
    cp "$source" "$temporary"
    copied=$(sha256_file "$temporary")
    [[ "$copied" == "$expected" ]] || { printf '%s changed while copying.\n' "$role" >&2; exit 1; }
    mv "$temporary" "$target"
  }

  contracts_tgz="$package_stage/littlepress-contracts-1.2.0.tgz"
  renderer_tgz="$package_stage/littlepress-web-1.2.0.tgz"
  foundation_file=$(printf '%s\n' "$validation_json" | jq -er '.artifacts["foundation-wheel"].file')
  sdk_file=$(printf '%s\n' "$validation_json" | jq -er '.artifacts["python-sdk-wheel"].file')
  foundation_wheel="$wheel_stage/$(basename -- "$foundation_file")"
  sdk_wheel="$wheel_stage/$(basename -- "$sdk_file")"
  copy_validated_artifact typescript-contracts "$contracts_tgz"
  copy_validated_artifact renderer-web "$renderer_tgz"
  copy_validated_artifact foundation-wheel "$foundation_wheel"
  copy_validated_artifact python-sdk-wheel "$sdk_wheel"

  # The normal Playground example uses this private optional package from the runtime checkout.
  "$SCRIPT_DIR/release/pack-aegis-runtime.sh" >/dev/null

  # Check both archives explicitly because pnpm may reuse an installed local package when the
  # lock is unchanged. The forced frozen install can then only install the locked batch.
  "$tools_python" "$SCRIPT_DIR/ci/verify-playground-install.py"
  CI=true corepack pnpm --dir "$REPO_ROOT/playground/web" install --frozen-lockfile --force
  rm -rf "$REPO_ROOT/playground/web/node_modules/.vite" "$REPO_ROOT/playground/web/node_modules/.littlepress-install.stamp"

  uv export --directory "$REPO_ROOT/playground/service" --frozen \
    --format requirements-txt --no-hashes > "$artifact_runtime/requirements.raw.txt"
  awk \
    -v root="$REPO_ROOT" \
    -v foundation="$foundation_wheel" \
    -v sdk="$sdk_wheel" '
      $0 == "-e ." { print "-e " root "/playground/service"; next }
      $0 == "-e ../../integrations/python" { print sdk; next }
      $0 == "-e ../../ui-foundation/surface/python" { print foundation; next }
      { print }
    ' "$artifact_runtime/requirements.raw.txt" > "$artifact_runtime/requirements.txt"
  uv venv --clear "$artifact_runtime/venv" --python "$(cat "$REPO_ROOT/.python-version")"
  artifact_python="$artifact_runtime/venv/bin/python"
  uv pip sync --python "$artifact_python" "$artifact_runtime/requirements.txt"
  "$tools_python" "$SCRIPT_DIR/release/record-client-installation.py" \
    --repo "$REPO_ROOT" \
    --manifest "$client_manifest" \
    --python "$artifact_python" \
    --web "$REPO_ROOT/playground/web" \
    --output "$artifact_runtime" \
    --include-contracts
fi

# Keep dependency and artifact preparation separate from the running services.
serve_args=(--artifact-python "$artifact_python")
[ "$native" = 1 ] || serve_args+=(--no-native)
if [ "$website" = 0 ]; then
  serve_args+=(--no-website)
else
  stamp_tool="$SCRIPT_DIR/ci/check-build-stamp.py"
  node_key="node=$(node -v)"
  website_install_stamp="$REPO_ROOT/website/node_modules/.littlepress-install.stamp"
  website_install_args=(
    --input "$REPO_ROOT/website/package.json"
    --input "$REPO_ROOT/website/pnpm-lock.yaml"
    --input "$REPO_ROOT/website/pnpm-workspace.yaml"
    --input "$REPO_ROOT/build/packages/littlepress-web-1.2.0.tgz"
    --extra-key "$node_key"
    --output "$REPO_ROOT/website/node_modules/.modules.yaml"
    --output "$REPO_ROOT/website/node_modules/.pnpm/lock.yaml"
    --output "$REPO_ROOT/website/node_modules/@littlepress/web/package.json"
  )
  website_ok=1
  if ! "$tools_python" "$stamp_tool" check --stamp "$website_install_stamp" "${website_install_args[@]}"; then
    website_install_digest="$("$tools_python" "$stamp_tool" hash-inputs "${website_install_args[@]}")"
    if CI=true corepack pnpm --dir "$REPO_ROOT/website" install --frozen-lockfile; then
      "$tools_python" "$stamp_tool" write --stamp "$website_install_stamp" --input-digest "$website_install_digest" "${website_install_args[@]}"
    else
      website_ok=0
    fi
  fi
  if [ "$website_ok" = 1 ] && (cd "$REPO_ROOT/website" && node scripts/stage-real-presets.mjs); then
    :
  else
    printf 'Website preparation failed; its entry will be unavailable.\n' >&2
    serve_args+=(--no-website)
  fi
fi
exec "$tools_python" "$SCRIPT_DIR/dev/dev-services.py" serve "${serve_args[@]}"
