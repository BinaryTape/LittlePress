#!/usr/bin/env sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)

printf '[bootstrap] Checking local toolchain...\n'
"$SCRIPT_DIR/doctor.sh"
PYTHON_BIN=$(uv python find "$(cat "$REPO_ROOT/.python-version")")

printf '[bootstrap] Packing current-source Web contracts and renderer...\n'
"$SCRIPT_DIR/release/pack-renderer-web.sh" >/dev/null
(
  cd "$REPO_ROOT/ui-foundation/surface/typescript"
  corepack pnpm --filter @littlepress/contracts build
  corepack pnpm --filter @littlepress/contracts pack \
    --pack-destination "$REPO_ROOT/build/packages" >/dev/null
)
"$PYTHON_BIN" "$SCRIPT_DIR/release/normalize-npm-archive.py" \
  "$REPO_ROOT/build/packages/littlepress-contracts-1.2.0.tgz"
"$SCRIPT_DIR/release/pack-aegis-runtime.sh" >/dev/null
"$PYTHON_BIN" "$SCRIPT_DIR/ci/verify-playground-install.py"

printf '[bootstrap] Installing pnpm workspace dependencies...\n'
for workspace in \
  ui-foundation/surface/typescript \
  generation/typeset \
  integrations/typescript \
  playground/web; do
  (cd "$REPO_ROOT/$workspace" && CI=true corepack pnpm install --frozen-lockfile)
done

# Aegis Live checks every generated program with this checker before showing it. Only Aegis Live
# needs it, so a failed build is reported at the end instead of stopping every other setup step.
printf '[bootstrap] Building the Aegis program checker...\n'
checker_built=true
"$REPO_ROOT/generation/aegis-check/scripts/build.sh" --force || checker_built=false

(cd "$REPO_ROOT/website" && CI=true corepack pnpm install --frozen-lockfile)

printf '[bootstrap] Enforcing 7-day dependency-age policy...\n'
"$PYTHON_BIN" "$SCRIPT_DIR/ci/check-web-package-age.py"
"$PYTHON_BIN" "$SCRIPT_DIR/ci/check-python-package-age.py"
"$PYTHON_BIN" "$SCRIPT_DIR/ci/check-android-package-age.py"

# `uv sync` builds the Rust answer core with maturin. On macOS, Xcode 26's `strip` can leave the
# extension's LINKEDIT string pool misaligned, so dyld refuses to load it; the linker leaves DWARF
# out of a Mach-O, so skipping the strip step there costs little.
if [[ "$(uname -s)" == "Darwin" ]]; then
  export CARGO_PROFILE_RELEASE_STRIP=none
fi

find \
  "$REPO_ROOT/ui-foundation/surface" \
  "$REPO_ROOT/atlas" \
  "$REPO_ROOT/generation" \
  "$REPO_ROOT/integrations" \
  "$REPO_ROOT/server" \
  "$REPO_ROOT/playground" \
  -name .venv -prune -o -name pyproject.toml -type f -print | sort | while IFS= read -r project_file; do
  service_dir=$(dirname "$project_file")
  service_label=${service_dir#"$REPO_ROOT/"}
  printf '[bootstrap] Syncing uv environment in %s...\n' "$service_label"
  (cd "$service_dir" && uv sync --frozen)
done

if [[ "$checker_built" != true ]]; then
  printf '[bootstrap] Everything else is set up, but the Aegis program checker did not build (see above); Aegis Live cannot show screens until ./generation/aegis-check/scripts/build.sh succeeds.\n' >&2
  exit 1
fi
printf '[bootstrap] Bootstrap complete.\n'
