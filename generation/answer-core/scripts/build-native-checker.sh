#!/usr/bin/env bash
# Build the browser checker and its linked workspace dependencies for a native library.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
OUT="${1:?Missing checker output directory}"

(
  cd "$REPO_ROOT/ui-foundation/surface/typescript"
  CI=true corepack pnpm --filter '@littlepress/aegis...' install --frozen-lockfile
  corepack pnpm --filter '@littlepress/aegis...' run build
)
cd "$REPO_ROOT/generation/aegis-check"
CI=true corepack pnpm install --frozen-lockfile
corepack pnpm run --silent build:browser -- "$OUT"
