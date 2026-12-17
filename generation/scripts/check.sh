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
"$MODULE_ROOT/answer-core/scripts/build-wasm.sh" --if-stale

REPO_ROOT="$(cd "$MODULE_ROOT/.." && pwd)"
TOOLS_PYTHON="$(uv python find "$(cat "$REPO_ROOT/.python-version")")"
STAMP_TOOL="$REPO_ROOT/scripts/ci/check-build-stamp.py"
PY_CORE_STAMP="$MODULE_ROOT/.venv/.littlepress-answer-core.stamp"
RUSTC_VERSION="$(cd "$MODULE_ROOT/answer-core" && rustc --version)"
CORE_INPUT_ARGS=(
  --input "$MODULE_ROOT/answer-core/crates"
  --input "$MODULE_ROOT/answer-core/Cargo.toml"
  --input "$MODULE_ROOT/answer-core/Cargo.lock"
  --input "$MODULE_ROOT/answer-core/pyproject.toml"
  --input "$MODULE_ROOT/answer-core/rust-toolchain.toml"
)
EXT_PATH="$(find "$MODULE_ROOT/.venv" -path '*/site-packages/_littlepress_answer_core*' -type f \( -name '*.so' -o -name '*.pyd' \) -print -quit 2>/dev/null || true)"
if [ -n "$EXT_PATH" ] && "$TOOLS_PYTHON" "$STAMP_TOOL" check --stamp "$PY_CORE_STAMP" \
  "${CORE_INPUT_ARGS[@]}" \
  --extra-key "$RUSTC_VERSION" \
  --output "$EXT_PATH"; then
  uv sync --frozen
elif [ -z "$EXT_PATH" ] && [ "${LITTLEPRESS_ANSWER_CORE_REBUILT:-0}" = "1" ]; then
  # Wave 1 in core.sh just rebuilt answer-core with the current rustc into uv's cache, and this
  # venv has no prior extension installed, so a plain sync reuses that exact build.
  CORE_DIGEST="$("$TOOLS_PYTHON" "$STAMP_TOOL" hash-inputs "${CORE_INPUT_ARGS[@]}" --extra-key "$RUSTC_VERSION")"
  uv sync --frozen
  EXT_PATH="$(find "$MODULE_ROOT/.venv" -path '*/site-packages/_littlepress_answer_core*' -type f \( -name '*.so' -o -name '*.pyd' \) -print -quit 2>/dev/null || true)"
  if [ -n "$EXT_PATH" ]; then
    "$TOOLS_PYTHON" "$STAMP_TOOL" write --stamp "$PY_CORE_STAMP" \
      --input-digest "$CORE_DIGEST" \
      "${CORE_INPUT_ARGS[@]}" \
      --extra-key "$RUSTC_VERSION" \
      --output "$EXT_PATH"
  fi
else
  CORE_DIGEST="$("$TOOLS_PYTHON" "$STAMP_TOOL" hash-inputs "${CORE_INPUT_ARGS[@]}" --extra-key "$RUSTC_VERSION")"
  uv sync --frozen --reinstall-package littlepress-answer-core
  EXT_PATH="$(find "$MODULE_ROOT/.venv" -path '*/site-packages/_littlepress_answer_core*' -type f \( -name '*.so' -o -name '*.pyd' \) -print -quit 2>/dev/null || true)"
  if [ -n "$EXT_PATH" ]; then
    "$TOOLS_PYTHON" "$STAMP_TOOL" write --stamp "$PY_CORE_STAMP" \
      --input-digest "$CORE_DIGEST" \
      "${CORE_INPUT_ARGS[@]}" \
      --extra-key "$RUSTC_VERSION" \
      --output "$EXT_PATH"
  fi
fi
# The formula typesetter (generation/typeset) runs in-process in the answer compiler.
CI=true corepack pnpm --dir "$MODULE_ROOT/typeset" install --frozen-lockfile
corepack pnpm --dir "$MODULE_ROOT/typeset" test
# The TypeScript LP-MDX answer compiler (generation/answer) is installed, built and tested here. It links the contracts package, the
# typesetter (installed above) and the Aegis checker, which is built here for it.
"$MODULE_ROOT/aegis-check/scripts/build.sh"
CI=true corepack pnpm --dir "$MODULE_ROOT/answer" install --frozen-lockfile
corepack pnpm --dir "$MODULE_ROOT/answer" typecheck
corepack pnpm --dir "$MODULE_ROOT/answer" test
uv run --no-sync python "$REPO_ROOT/scripts/ci/run-pytest-parallel.py"
uv run --no-sync ruff check src tests
uv run --no-sync mypy src tests
uv build --out-dir "$DIST_DIR"

# The Aegis checker (generation/aegis-check, owned by this module) has Node tests that are its only executable coverage;
# the uv steps above never load them. Foundation's TypeScript dist is already built
# by the caller (scripts/ci/core.sh) as this module's prerequisite.
CI=true corepack pnpm --dir "$MODULE_ROOT/aegis-check" install --frozen-lockfile
corepack pnpm --dir "$MODULE_ROOT/aegis-check" test
