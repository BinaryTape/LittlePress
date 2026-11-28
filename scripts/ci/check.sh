#!/usr/bin/env sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

# CI splits this same work across three jobs (core: Linux; android: Linux; apple: macOS) so a
# change only needs the runners it actually touches -- see .github/workflows/checks.yml and
# .github/ci-paths.yml. Locally, none of those jobs' path-filter env vars are set, so each script
# below defaults to running everything, in the same order this file has always run it.
"$SCRIPT_DIR/core.sh"
"$SCRIPT_DIR/android.sh"
"$SCRIPT_DIR/apple.sh"
