#!/usr/bin/env bash
set -euo pipefail

MODULE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$MODULE_ROOT/.." && pwd)"

# The same prerequisites, in the same order, as integrations/scripts/check.sh: the renderer and
# contracts, then the in-process LP-MDX compiler, then the MCP server bundle.
(
  cd "$REPO_ROOT/ui-foundation/surface/typescript"
  corepack pnpm install --frozen-lockfile
  corepack pnpm --filter @littlepress/contracts --filter @littlepress/aegis --filter @littlepress/web build
)
for dir in generation/aegis-check generation/typeset generation/answer; do
  corepack pnpm --dir "$REPO_ROOT/$dir" install --frozen-lockfile
done
corepack pnpm --dir "$REPO_ROOT/generation/aegis-check" run build
corepack pnpm --dir "$REPO_ROOT/generation/answer" run build
corepack pnpm --dir "$MODULE_ROOT/typescript" install --frozen-lockfile
corepack pnpm --dir "$MODULE_ROOT/typescript" --filter @littlepress/mcp run build "$@"
