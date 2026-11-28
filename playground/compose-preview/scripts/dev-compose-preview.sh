#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
PORT="${LITTLEPRESS_COMPOSE_PREVIEW_PORT:-8210}"
case "${1:-}" in
  "") "$ROOT/playground/compose-preview/scripts/check-compose-preview.sh" ;;
  --no-build) ;;
  *) printf 'Usage: %s [--no-build]\n' "$0" >&2; exit 2 ;;
esac

WORKER="$ROOT/playground/compose-preview/build/install/compose-preview/bin/compose-preview"
if [[ ! -x "$WORKER" ]]; then
  printf 'Build the preview worker first: ./playground/compose-preview/scripts/check-compose-preview.sh\n' >&2
  exit 1
fi
printf 'Starting read-only Compose preview at 127.0.0.1:%s; existing Web/Python services are unchanged.\n' "$PORT"
exec "$WORKER"
