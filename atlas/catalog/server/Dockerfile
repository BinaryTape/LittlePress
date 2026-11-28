# LittlePress Atlas Lab data service, as a container.
#
# Build from the repository root: the service reads Atlas's business sources and three of
# Foundation's versioned catalog files, so both have to be in the build context.
#
#   docker build -f atlas/catalog/server/Dockerfile -t littlepress-atlas .
#
# Only Node's standard library is used; there is nothing to install. The image listens on
# every interface inside the container, so it refuses to start without LITTLEPRESS_TOKEN and
# then wants the token on every request but the health check. It answers loopback hosts only
# until the deployment names its public origins in LITTLEPRESS_ATLAS_LAB_PUBLIC_ORIGINS (see
# server/README.md).

FROM node:24-slim

ENV NODE_ENV=production \
    LITTLEPRESS_ATLAS_LAB_LISTEN_HOST=0.0.0.0

WORKDIR /app
# The server resolves Foundation's files relative to its own path, so keep the repository
# layout: atlas/catalog/... next to ui-foundation/surface/contracts/catalog/...
COPY --chown=root:root ui-foundation/surface/contracts/catalog ui-foundation/surface/contracts/catalog
COPY --chown=root:root atlas/catalog atlas/catalog

# Files stay owned by root and read-only to the service user.
USER node
EXPOSE 8123

ENTRYPOINT ["node", "atlas/catalog/server/server.mjs", "8123"]
