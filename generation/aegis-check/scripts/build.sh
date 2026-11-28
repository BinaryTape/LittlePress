#!/usr/bin/env bash
# Installs this package's locked dependencies and builds dist/, which scripts/ui-check.mjs imports.
# Each step is skipped when it has nothing to do: the install when pnpm-lock.yaml and package.json
# are unchanged since the last install this script ran, the build when scripts/build-state.mjs
# reports dist/ as fresh. Pass --force to run both anyway.
set -euo pipefail

MODULE_ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
# Run pnpm from the package directory so Corepack reads this package's `packageManager` pin.
cd "$MODULE_ROOT"
force=false
[[ "${1:-}" == "--force" ]] && force=true

stamp=node_modules/.aegis-check-install
wanted=$(cat pnpm-lock.yaml package.json | shasum -a 256 | cut -d' ' -f1)
if $force || [[ ! -f "$stamp" || "$(cat "$stamp")" != "$wanted" ]]; then
  CI=true corepack pnpm install --frozen-lockfile
  printf '%s\n' "$wanted" > "$stamp"
fi

if ! $force && [[ "$(node scripts/build-state.mjs)" == '{"state":"fresh"}' ]]; then
  printf '[aegis-check] dist/ is up to date.\n'
  exit 0
fi
corepack pnpm run build
