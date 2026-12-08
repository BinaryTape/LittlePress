#!/usr/bin/env bash
set -euo pipefail

# Xcode 26's `strip` can leave the answer-core extension's LINKEDIT string pool misaligned, which
# dyld rejects; macOS linkers leave DWARF out anyway, so skip the release strip step there (as
# scripts/bootstrap.sh does) whenever this script rebuilds the extension.
if [[ "$(uname -s)" == "Darwin" ]]; then
  export CARGO_PROFILE_RELEASE_STRIP=none
fi

MODULE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="$(mktemp -d)"
trap 'rm -rf "$DIST_DIR"' EXIT
cd "$MODULE_ROOT"

if command -v rustup >/dev/null 2>&1; then
  TOOLCHAIN_BIN="$(dirname "$(cd "$MODULE_ROOT/answer-core" && rustup which cargo)")"
  export PATH="$TOOLCHAIN_BIN:$PATH"
fi

# Verify and build the shared Rust LP-MDX answer core (used by Python via PyO3 and TS via WASM).
cargo test --manifest-path "$MODULE_ROOT/answer-core/Cargo.toml" -p littlepress-answer-core
# Clippy at its default levels: deny-by-default (correctness) lints fail the check, warnings do not.
cargo clippy --manifest-path "$MODULE_ROOT/answer-core/Cargo.toml" -p littlepress-answer-core --all-targets
# Licenses of every crate in answer-core/Cargo.lock (policy: answer-core/deny.toml). Licenses are
# fixed by the lockfile, so they fail the check. Advisories come from the live RustSec database, so
# a new advisory or an unreachable database only warns: it must not fail unrelated changes.
if command -v cargo-deny >/dev/null 2>&1; then
  (cd "$MODULE_ROOT/answer-core" && cargo deny check licenses)
  if ! (cd "$MODULE_ROOT/answer-core" && cargo deny check advisories); then
    echo "::warning title=cargo deny advisories::answer-core/Cargo.lock has a new RustSec advisory or the database could not be fetched; see the log above."
  fi
elif [[ "${CI:-}" == "true" ]]; then
  echo "cargo-deny is required in CI (cargo install --locked cargo-deny)" >&2
  exit 1
else
  echo "[generation] Skipping cargo deny: install it with \`cargo install --locked cargo-deny\`."
fi
"$MODULE_ROOT/answer-core/scripts/build-wasm.sh"

uv sync --frozen --reinstall-package littlepress-answer-core
# The formula typesetter (generation/typeset) runs in-process in the answer compiler.
CI=true corepack pnpm --dir "$MODULE_ROOT/typeset" install --frozen-lockfile
corepack pnpm --dir "$MODULE_ROOT/typeset" test
# The TypeScript LP-MDX answer compiler (generation/answer) is installed, built and tested here. It links the contracts package, the
# typesetter (installed above) and the Aegis checker, which is built here for it.
"$MODULE_ROOT/aegis-check/scripts/build.sh"
CI=true corepack pnpm --dir "$MODULE_ROOT/answer" install --frozen-lockfile
corepack pnpm --dir "$MODULE_ROOT/answer" typecheck
corepack pnpm --dir "$MODULE_ROOT/answer" test
uv run pytest
uv run ruff check src tests
uv run mypy src tests
uv build --out-dir "$DIST_DIR"

# The Aegis checker (generation/aegis-check, owned by this module) has Node tests that are its only executable coverage;
# the uv steps above never load them. Foundation's TypeScript dist is already built
# by the caller (scripts/ci/core.sh) as this module's prerequisite.
CI=true corepack pnpm --dir "$MODULE_ROOT/aegis-check" install --frozen-lockfile
corepack pnpm --dir "$MODULE_ROOT/aegis-check" test
