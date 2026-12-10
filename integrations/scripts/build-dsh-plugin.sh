#!/usr/bin/env bash
set -euo pipefail

MODULE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$MODULE_ROOT/.." && pwd)"

# Each workspace resolves its own pinned pnpm version and public package outputs.
(
  cd "$REPO_ROOT/ui-foundation/surface/typescript"
  corepack pnpm install --frozen-lockfile
  corepack pnpm --filter @littlepress/contracts --filter @littlepress/aegis --filter @littlepress/web build
)
# The in-process LP-MDX compiler (generation-core) and its typesetter assets must be built first.
for dir in generation/aegis-check generation/typeset generation/answer; do
  corepack pnpm --dir "$REPO_ROOT/$dir" install --frozen-lockfile
done
corepack pnpm --dir "$REPO_ROOT/generation/aegis-check" run build
corepack pnpm --dir "$REPO_ROOT/generation/answer" run build:wasm
corepack pnpm --dir "$REPO_ROOT/generation/answer" run build
(
  cd "$MODULE_ROOT/typescript"
  corepack pnpm install --frozen-lockfile
  corepack pnpm build
  corepack pnpm --filter @littlepress/dsh build "$@"
)
