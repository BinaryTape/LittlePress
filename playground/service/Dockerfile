# LittlePress Playground service (the studio backend) as a container.
#
# Build from the repository root, not from this directory: the service depends on sibling
# Python modules (surface, integrations), so they have to be in the build context.
#
#   docker build -f playground/service/Dockerfile -t littlepress-playground .
#
# The image runs the relay to the generation API, the studio token check, and the Aegis Live
# conversations. The generation API writes their screens, so it needs
# LITTLEPRESS_AEGIS_PROGRAMS_ENABLED=true. The Compose and SwiftUI preview workers are separate
# images/processes and are not part of this image. Configuration arrives as environment variables;
# nothing about a deployment is baked in.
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


FROM python:3.13-slim AS runtime

ENV PATH="/app/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

RUN useradd --create-home --uid 10001 littlepress
WORKDIR /app

COPY --from=builder --chown=littlepress:littlepress /build/playground/service/.venv /app/.venv

# The Playground's copy of the sample photos, handed to the Compose preview worker (which never
# downloads an image) when a preset shows them.
COPY --chown=littlepress:littlepress playground/web/public/samples/images /app/sample-images

# Aegis Live customer scenario profiles.
COPY --chown=littlepress:littlepress playground/service/aegis-live-profiles /app/aegis-live-profiles

ENV LITTLEPRESS_PLAYGROUND_SAMPLE_IMAGES=/app/sample-images \
    VOICE_UI_PROFILES=/app/aegis-live-profiles

USER littlepress
EXPOSE 8200

# Exec form so Uvicorn receives SIGTERM directly. `python -m` rather than the `uvicorn`
# script: the script's shebang still names the builder's virtualenv path. The entry point checks
# that LITTLEPRESS_TOKEN is set for this non-loopback address and gives open streams (a Report
# stream can stay open for minutes) 30 seconds to end before the container stops.
ENTRYPOINT ["python", "-m", "littlepress_playground", "--host", "0.0.0.0", "--port", "8200"]
