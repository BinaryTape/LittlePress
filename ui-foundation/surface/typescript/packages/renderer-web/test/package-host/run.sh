#!/usr/bin/env bash
# Copy this fixture into clean hosts and test only the installed private tarball.
set -euo pipefail

if [ "$#" -ne 1 ] || [ ! -f "$1" ]; then
  printf 'Usage: %s /absolute/path/littlepress-renderer-web-VERSION.tgz\n' "$0" >&2
  exit 2
fi

FIXTURE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EXPECTED_RENDERER_VERSION="$(node -p 'require(process.argv[1]).version' "$FIXTURE_ROOT/../../package.json")"
TARBALL="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
WORK_ROOT="$(mktemp -d)"
trap 'rm -rf "$WORK_ROOT"' EXIT

for react_version in 18.3.1 19.3.0; do
  HOST="$WORK_ROOT/react-$react_version"
  mkdir -p "$HOST"
  cp "$FIXTURE_ROOT/index.html" "$FIXTURE_ROOT/host.jsx" "$FIXTURE_ROOT/browser-check.mjs" "$HOST/"
  (
    cd "$HOST"
    npm install --ignore-scripts --no-audit --no-fund --no-package-lock \
      "$TARBALL" "react@$react_version" "react-dom@$react_version" \
      esbuild@0.25.12 playwright@1.62.0 >/dev/null
    if [ "$react_version" = 18.3.1 ]; then
      # Match the fixture's pinned Playwright, even on an empty browser cache.
      # Linux also needs the shared libraries used by the downloaded Chromium;
      # self-hosted Linux runners without passwordless sudo rely on pre-installed host libraries.
      if [ "$(uname -s)" = Linux ]; then
        if [ "$(id -u)" -eq 0 ] || sudo -n true >/dev/null 2>&1; then
          ./node_modules/.bin/playwright install --with-deps chromium
        else
          printf '[package-host] Skipping Playwright --with-deps (non-root without passwordless sudo); relying on pre-installed host system libraries.\n'
          ./node_modules/.bin/playwright install chromium
        fi
      else
        ./node_modules/.bin/playwright install chromium
      fi
    fi
    test ! -L node_modules/@littlepress/renderer-web
    EXPECTED_RENDERER_VERSION="$EXPECTED_RENDERER_VERSION" node --input-type=module -e \
      'const fs = await import("node:fs/promises"); const p = JSON.parse(await fs.readFile("node_modules/@littlepress/renderer-web/package.json", "utf8")); if (p.name !== "@littlepress/renderer-web" || p.version !== process.env.EXPECTED_RENDERER_VERSION) throw new Error("wrong installed renderer"); const renderer = await import("@littlepress/renderer-web"); if (renderer.rendererVersion !== p.version || renderer.rendererProtocolVersion !== "1.0" || renderer.rendererSpecVersion !== "v1.0") throw new Error("wrong installed renderer version or protocol exports");'
    ./node_modules/.bin/esbuild host.jsx --bundle --format=esm --outfile=app.js --metafile=meta.json >/dev/null
    if grep -Fq '/ui-foundation/surface/typescript/packages/renderer-web/src/' meta.json; then
      echo "package host bundled repository source instead of the installed tarball" >&2
      exit 1
    fi
    node browser-check.mjs
  )
done

echo "Renderer package host: React 18 and 19 Widget/Report rendering and action callbacks passed."
