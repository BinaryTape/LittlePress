# LittlePress Playground service (the studio backend) as a container.
#
# Build from the repository root, not from this directory: the service depends on sibling
# Python modules (surface, integrations) and the Node-based Aegis UI checker
# (generation/aegis-check + ui-foundation/aegis/runtime + ui-foundation/surface/typescript), so they have to be in the build context.
#
#   docker build -f playground/service/Dockerfile -t littlepress-playground .
#
# The image runs the relay to the generation API, the studio token check, and the Aegis Live
# voice/UI backend (with Node 24 for ui-check.mjs). The Compose and SwiftUI preview workers are
# separate images/processes and are not part of this image. Configuration arrives as environment
# variables; nothing about a deployment is baked in.
#
# The container listens on 0.0.0.0, so it refuses to start without LITTLEPRESS_TOKEN:
#
#   docker run -e LITTLEPRESS_TOKEN=... -p 127.0.0.1:8200:8200 littlepress-playground

FROM python:3.13-slim AS builder

COPY --from=ghcr.io/astral-sh/uv:0.5.11 /uv /usr/local/bin/uv

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never

WORKDIR /build

# Copied in dependency order so a change to the service alone does not rebuild the rest.
COPY ui-foundation/surface/python ui-foundation/surface/python
COPY integrations/python integrations/python
COPY playground/service playground/service

WORKDIR /build/playground/service

# `--no-editable` puts real wheels in the virtualenv, so the runtime image does not need the
# source trees. The local packages are reinstalled explicitly for the same reason as in
# server/api/Dockerfile: their versions never change, so a warm uv cache would
# otherwise serve a wheel built from older source.
RUN uv sync --frozen --no-dev --no-editable \
      --reinstall-package littlepress-contracts \
      --reinstall-package littlepress-integrations \
      --reinstall-package littlepress-playground


FROM node:24-trixie-slim AS node-builder

RUN corepack enable && corepack prepare pnpm@11.22.0 --activate

WORKDIR /build

# Build the Aegis UI runtime dependencies and checker, then prune devDependencies (TypeScript,
# esbuild, Playwright, Three.js) so only the compiled checker and its runtime deps reach the image.
COPY ui-foundation/surface/LICENSE ui-foundation/surface/LICENSE
COPY ui-foundation/surface/contracts ui-foundation/surface/contracts
# The contracts build regenerates-and-checks its catalog validator from the pinned A2UI schemas.
COPY ui-foundation/surface/python/src/littlepress_contracts/contracts/a2ui ui-foundation/surface/python/src/littlepress_contracts/contracts/a2ui
COPY ui-foundation/surface/typescript ui-foundation/surface/typescript
COPY ui-foundation/aegis/spec ui-foundation/aegis/spec
COPY ui-foundation/aegis/runtime ui-foundation/aegis/runtime
COPY generation/aegis-check generation/aegis-check

RUN cd /build/ui-foundation/surface/typescript \
    && CI=true pnpm install --frozen-lockfile \
    && pnpm --filter @littlepress/aegis... build \
    && CI=true pnpm install --frozen-lockfile --prod

RUN cd /build/generation/aegis-check \
    && CI=true pnpm install --frozen-lockfile \
    && pnpm build \
    && CI=true pnpm install --frozen-lockfile --prod


FROM python:3.13-slim AS runtime

ENV PATH="/app/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

RUN useradd --create-home --uid 10001 littlepress
WORKDIR /app

COPY --from=node-builder /usr/local/bin/node /usr/local/bin/node
COPY --from=builder --chown=littlepress:littlepress /build/playground/service/.venv /app/.venv

# The Playground's copy of the sample photos, handed to the Compose preview worker (which never
# downloads an image) when a preset shows them.
COPY --chown=littlepress:littlepress playground/web/public/samples/images /app/sample-images

# Aegis Live customer scenario profiles, authoring guide, and compiled Node checker.
# Keep the ui-foundation/surface/typescript and generation/aegis-check sibling layout so pnpm's
# `link:../../ui-foundation/surface/typescript/packages/*` links resolve unchanged.
COPY --chown=littlepress:littlepress playground/service/aegis-live-profiles /app/aegis-live-profiles
COPY --from=node-builder --chown=littlepress:littlepress \
    /build/generation/aegis-check/src/aegis-ui/authoring-guide.md \
    /build/generation/aegis-check/src/aegis-ui/live-program-rules.md \
    /build/generation/aegis-check/src/aegis-ui/live-scene-rule.md \
    /build/generation/aegis-check/src/aegis-ui/three-scene-guide.md \
    /app/aegis-check/
COPY --from=node-builder --chown=littlepress:littlepress \
    /build/ui-foundation/surface/typescript/node_modules /app/aegis-check/ui-foundation/surface/typescript/node_modules
COPY --from=node-builder --chown=littlepress:littlepress \
    /build/ui-foundation/surface/typescript/packages/contracts/package.json /app/aegis-check/ui-foundation/surface/typescript/packages/contracts/package.json
COPY --from=node-builder --chown=littlepress:littlepress \
    /build/ui-foundation/surface/typescript/packages/contracts/dist /app/aegis-check/ui-foundation/surface/typescript/packages/contracts/dist
COPY --from=node-builder --chown=littlepress:littlepress \
    /build/ui-foundation/surface/typescript/packages/contracts/node_modules /app/aegis-check/ui-foundation/surface/typescript/packages/contracts/node_modules
COPY --from=node-builder --chown=littlepress:littlepress \
    /build/ui-foundation/aegis/runtime/package.json /app/aegis-check/ui-foundation/aegis/runtime/package.json
COPY --from=node-builder --chown=littlepress:littlepress \
    /build/ui-foundation/aegis/runtime/dist /app/aegis-check/ui-foundation/aegis/runtime/dist
COPY --from=node-builder --chown=littlepress:littlepress \
    /build/ui-foundation/aegis/runtime/assets /app/aegis-check/ui-foundation/aegis/runtime/assets
COPY --from=node-builder --chown=littlepress:littlepress \
    /build/ui-foundation/aegis/runtime/node_modules /app/aegis-check/ui-foundation/aegis/runtime/node_modules
COPY --from=node-builder --chown=littlepress:littlepress \
    /build/generation/aegis-check/package.json /app/aegis-check/generation/aegis-check/package.json
COPY --from=node-builder --chown=littlepress:littlepress \
    /build/generation/aegis-check/dist /app/aegis-check/generation/aegis-check/dist
COPY --from=node-builder --chown=littlepress:littlepress \
    /build/generation/aegis-check/node_modules /app/aegis-check/generation/aegis-check/node_modules
COPY --from=node-builder --chown=littlepress:littlepress \
    /build/generation/aegis-check/scripts/ui-check.mjs \
    /build/generation/aegis-check/scripts/runtime-pin.mjs \
    /app/aegis-check/generation/aegis-check/scripts/

ENV LITTLEPRESS_PLAYGROUND_SAMPLE_IMAGES=/app/sample-images \
    VOICE_UI_PROFILES=/app/aegis-live-profiles \
    VOICE_UI_GUIDE=/app/aegis-check/authoring-guide.md \
    VOICE_UI_RULES=/app/aegis-check/live-program-rules.md \
    VOICE_UI_SCENE_GUIDE=/app/aegis-check/three-scene-guide.md \
    VOICE_UI_CHECKER=/app/aegis-check/generation/aegis-check/scripts/ui-check.mjs

USER littlepress
EXPOSE 8200

# Exec form so Uvicorn receives SIGTERM directly. `python -m` rather than the `uvicorn`
# script: the script's shebang still names the builder's virtualenv path. The entry point checks
# that LITTLEPRESS_TOKEN is set for this non-loopback address and gives open streams (a Report
# stream can stay open for minutes) 30 seconds to end before the container stops.
ENTRYPOINT ["python", "-m", "littlepress_playground", "--host", "0.0.0.0", "--port", "8200"]
