#!/usr/bin/env bash
# The public website (the home page) has its own pnpm workspace. Its one code
# dependency is the complete Web renderer tarball. Build and pack the same source twice first;
# byte equality makes accidental nondeterministic customer artifacts fail locally. The frozen
# install then proves pnpm-lock.yaml describes that exact tarball before tests and static build.
set -euo pipefail

WEBSITE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$WEBSITE_ROOT/.." && pwd)"
"$REPO_ROOT/scripts/release/pack-renderer-web.sh" >/dev/null

cd "$WEBSITE_ROOT"
CI=true corepack pnpm install --frozen-lockfile
corepack pnpm test
corepack pnpm build
