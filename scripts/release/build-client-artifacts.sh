#!/usr/bin/env bash
# Build the five private client packages once and record their exact identities and bytes.
set -euo pipefail

LP_REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LP_TOOLS_PYTHON="$(uv python find "$(cat "$LP_REPO/.python-version")")"
LP_COMMIT="$(git -C "$LP_REPO" rev-parse HEAD)"
[ -z "$(git -C "$LP_REPO" status --porcelain --untracked-files=normal)" ] || {
  echo 'Commit the client package sources before building a reproducible artifact set.' >&2
  exit 1
}

LP_OUTPUT="${1:-$LP_REPO/build/client-artifacts-${LP_COMMIT:0:12}}"
LP_PARENT="$(dirname "$LP_OUTPUT")"
mkdir -p "$LP_PARENT"
LP_PARENT="$(cd "$LP_PARENT" && pwd)"
LP_OUTPUT="$LP_PARENT/$(basename "$LP_OUTPUT")"

for LP_COMMAND in jq unzip tar; do
  command -v "$LP_COMMAND" >/dev/null || {
    echo "The client artifact builder requires $LP_COMMAND." >&2
    exit 1
  }
done

if ! mkdir "$LP_OUTPUT"; then
  echo "Output already exists: $LP_OUTPUT. Choose a new write-once directory." >&2
  exit 1
fi
LP_KEEP_OUTPUT=false
LP_SESSION=""
LP_CHECKOUT=""
lp_cleanup() {
  if [ -n "$LP_CHECKOUT" ]; then
    git -C "$LP_REPO" worktree remove --force "$LP_CHECKOUT" >/dev/null 2>&1 || true
  fi
  if [ -n "$LP_SESSION" ]; then
    rm -rf "$LP_SESSION"
  fi
  if [ "$LP_KEEP_OUTPUT" = false ]; then
    rm -rf "$LP_OUTPUT"
  fi
}
trap lp_cleanup EXIT
LP_SESSION="$(mktemp -d "$LP_PARENT/.client-artifacts.building.XXXXXX")"
LP_CHECKOUT="$LP_SESSION/source"
LP_WORK="$LP_OUTPUT"
LP_BUILD="$LP_SESSION/build"

# Build from a new detached worktree. A clean status in the caller does not prove that ignored
# dist directories are fresh, while this checkout starts with tracked source only.
git -C "$LP_REPO" worktree add --detach --quiet "$LP_CHECKOUT" "$LP_COMMIT"
[ "$LP_COMMIT" = "$(git -C "$LP_CHECKOUT" rev-parse HEAD)" ]
[ -z "$(git -C "$LP_CHECKOUT" status --porcelain --untracked-files=normal)" ]
mkdir -p "$LP_WORK/files" "$LP_BUILD/foundation" "$LP_BUILD/python-sdk" \
  "$LP_BUILD/contracts" "$LP_BUILD/typescript-sdk"

uv build --directory "$LP_CHECKOUT/ui-foundation/surface/python" --wheel \
  --out-dir "$LP_BUILD/foundation" >/dev/null
uv build --directory "$LP_CHECKOUT/integrations/python" --wheel \
  --out-dir "$LP_BUILD/python-sdk" >/dev/null

CI=true corepack pnpm --dir "$LP_CHECKOUT/ui-foundation/surface/typescript" install --frozen-lockfile
corepack pnpm --dir "$LP_CHECKOUT/ui-foundation/surface/typescript" \
  --filter @littlepress/ui-foundation-contracts build
corepack pnpm --dir "$LP_CHECKOUT/ui-foundation/surface/typescript" \
  --filter @littlepress/ui-foundation-contracts pack \
  --pack-destination "$LP_BUILD/contracts" >/dev/null

# The customer SDK only imports the already-built contracts package. Link that owner package and
# reuse the pinned TypeScript binary from the Foundation install, so the unrelated DSH plugin
# workspace is outside this artifact build's install graph.
LP_FOUNDATION_TYPESCRIPT_VERSION="$(jq -er '.devDependencies.typescript' \
  "$LP_CHECKOUT/ui-foundation/surface/typescript/package.json")"
LP_HARNESS_TYPESCRIPT_VERSION="$(jq -er '.devDependencies.typescript' \
  "$LP_CHECKOUT/integrations/typescript/package.json")"
[ "$LP_FOUNDATION_TYPESCRIPT_VERSION" = "$LP_HARNESS_TYPESCRIPT_VERSION" ] || {
  echo 'Foundation and Harness must pin the same TypeScript version for this package build.' >&2
  exit 1
}
mkdir -p "$LP_CHECKOUT/integrations/typescript/node_modules/@littlepress"
ln -s "$LP_CHECKOUT/ui-foundation/surface/typescript/packages/contracts" \
  "$LP_CHECKOUT/integrations/typescript/node_modules/@littlepress/ui-foundation-contracts"
(
  cd "$LP_CHECKOUT/integrations/typescript"
  node "$LP_CHECKOUT/ui-foundation/surface/typescript/node_modules/typescript/bin/tsc" -p tsconfig.json
)
if ! jq -e '[.dependencies // {} | keys[] | select(startswith("@deepseek-ai/"))] | length == 0' \
  "$LP_CHECKOUT/integrations/typescript/package.json" >/dev/null; then
  echo 'The TypeScript SDK package declares a DSH-only production dependency.' >&2
  exit 1
fi
corepack pnpm --dir "$LP_CHECKOUT/integrations/typescript" pack \
  --pack-destination "$LP_BUILD/typescript-sdk" >/dev/null

LP_RENDERER_PATH="$("$LP_CHECKOUT/scripts/release/pack-renderer-web.sh" | tail -n 1)"

LP_FOUNDATION_WHEEL="$(find "$LP_BUILD/foundation" -maxdepth 1 -type f -name '*.whl')"
LP_PYTHON_SDK_WHEEL="$(find "$LP_BUILD/python-sdk" -maxdepth 1 -type f -name '*.whl')"
LP_CONTRACTS_TGZ="$(find "$LP_BUILD/contracts" -maxdepth 1 -type f -name '*.tgz')"
LP_TYPESCRIPT_SDK_TGZ="$(find "$LP_BUILD/typescript-sdk" -maxdepth 1 -type f -name '*.tgz')"

for LP_SOURCE in "$LP_FOUNDATION_WHEEL" "$LP_PYTHON_SDK_WHEEL" "$LP_CONTRACTS_TGZ" \
  "$LP_TYPESCRIPT_SDK_TGZ" "$LP_RENDERER_PATH"; do
  [ -f "$LP_SOURCE" ] || { echo "Expected one built package, got: $LP_SOURCE" >&2; exit 1; }
  cp "$LP_SOURCE" "$LP_WORK/files/$(basename "$LP_SOURCE")"
done
"$LP_TOOLS_PYTHON" "$LP_CHECKOUT/scripts/release/normalize-npm-archive.py" \
  "$LP_WORK/files/$(basename "$LP_CONTRACTS_TGZ")" \
  "$LP_WORK/files/$(basename "$LP_TYPESCRIPT_SDK_TGZ")" \
  "$LP_WORK/files/$(basename "$LP_RENDERER_PATH")"

LP_MANIFEST_ITEMS="$LP_WORK/items.jsonl"
: > "$LP_MANIFEST_ITEMS"

lp_sha256() {
  if command -v sha256sum >/dev/null; then sha256sum "$1" | awk '{print $1}'; else shasum -a 256 "$1" | awk '{print $1}'; fi
}

lp_add_wheel() {
  local role="$1" file="$2" expected_name="$3"
  local metadata name version size hash
  metadata="$(unzip -p "$file" '*-info/METADATA')"
  name="$(printf '%s\n' "$metadata" | awk -F ': ' '$1 == "Name" {print $2; exit}')"
  version="$(printf '%s\n' "$metadata" | awk -F ': ' '$1 == "Version" {print $2; exit}')"
  [ "$name" = "$expected_name" ] && [ -n "$version" ] || {
    echo "Unexpected wheel identity for $role: $name $version" >&2
    exit 1
  }
  size="$(wc -c < "$file" | tr -d ' ')"
  hash="$(lp_sha256 "$file")"
  jq -cn --arg role "$role" --arg file "files/$(basename "$file")" --arg name "$name" \
    --arg version "$version" --argjson size "$size" --arg sha256 "$hash" \
    '{role:$role,file:$file,package:{name:$name,version:$version},size:$size,sha256:$sha256}' \
    >> "$LP_MANIFEST_ITEMS"
}

lp_add_npm() {
  local role="$1" file="$2" expected_name="$3"
  local identity name version size hash
  identity="$(tar -xOf "$file" package/package.json)"
  name="$(jq -er '.name' <<<"$identity")"
  version="$(jq -er '.version' <<<"$identity")"
  [ "$name" = "$expected_name" ] || {
    echo "Unexpected npm package identity for $role: $name $version" >&2
    exit 1
  }
  size="$(wc -c < "$file" | tr -d ' ')"
  hash="$(lp_sha256 "$file")"
  jq -cn --arg role "$role" --arg file "files/$(basename "$file")" --arg name "$name" \
    --arg version "$version" --argjson size "$size" --arg sha256 "$hash" \
    '{role:$role,file:$file,package:{name:$name,version:$version},size:$size,sha256:$sha256}' \
    >> "$LP_MANIFEST_ITEMS"
}

lp_add_wheel foundation-wheel "$LP_WORK/files/$(basename "$LP_FOUNDATION_WHEEL")" \
  littlepress-ui-foundation
lp_add_wheel python-sdk-wheel "$LP_WORK/files/$(basename "$LP_PYTHON_SDK_WHEEL")" \
  littlepress-harness-integrations
lp_add_npm typescript-contracts "$LP_WORK/files/$(basename "$LP_CONTRACTS_TGZ")" \
  @littlepress/ui-foundation-contracts
lp_add_npm typescript-sdk "$LP_WORK/files/$(basename "$LP_TYPESCRIPT_SDK_TGZ")" \
  @littlepress/harness-integrations
lp_add_npm renderer-web "$LP_WORK/files/$(basename "$LP_RENDERER_PATH")" \
  @littlepress/renderer-web

jq -s --arg source "$LP_COMMIT" \
  '{schema_version:1,source_commit:$source,source_clean:true,artifacts:.}' \
  "$LP_MANIFEST_ITEMS" > "$LP_WORK/client-manifest.json"

# Keep the write-once result limited to the five customer files and their one manifest.
rm -f "$LP_MANIFEST_ITEMS"
[ "$(find "$LP_WORK/files" -maxdepth 1 -type f | wc -l | tr -d ' ')" = 5 ]
[ "$(find "$LP_WORK" -maxdepth 1 -type f | wc -l | tr -d ' ')" = 1 ]

[ "$LP_COMMIT" = "$(git -C "$LP_REPO" rev-parse HEAD)" ] && \
  [ -z "$(git -C "$LP_REPO" status --porcelain --untracked-files=normal)" ] || {
  echo 'Sources changed while the client packages were being built; discard this artifact set.' >&2
  exit 1
}
[ "$LP_COMMIT" = "$(git -C "$LP_CHECKOUT" rev-parse HEAD)" ] && \
  [ -z "$(git -C "$LP_CHECKOUT" status --porcelain --untracked-files=normal)" ] || {
  echo 'The temporary source checkout changed while building client packages.' >&2
  exit 1
}

python3 "$LP_REPO/scripts/release/validate-client-artifacts.py" \
  --repo "$LP_REPO" "$LP_WORK/client-manifest.json" >/dev/null
LP_KEEP_OUTPUT=true
lp_cleanup
trap - EXIT
printf '[client artifacts] %s\n' "$LP_OUTPUT/client-manifest.json"
printf '[client artifacts] Built private files only; nothing was published or delivered.\n'
