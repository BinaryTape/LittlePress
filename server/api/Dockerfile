# LittlePress Cloud API.
#
# Build from the repository root, not from this directory: the service depends on three
# sibling modules by path (surface, atlas, generation), so they have to be in
# the build context.
#
#   docker build -f server/api/Dockerfile -t littlepress-api .
#
# This Dockerfile stays platform-neutral. The self-hosted package builds it for linux/amd64
# (scripts/release/build-onprem-package.sh).
#
# Nothing about a managed provider is baked in; the model endpoint and keys arrive as
# environment variables or secret files. The container listens on every interface
# (LITTLEPRESS_HOST=0.0.0.0), so it refuses to start unless LITTLEPRESS_TOKEN is given, as an
# environment variable or as the file LITTLEPRESS_TOKEN in LITTLEPRESS_SECRETS_DIR.

FROM python:3.13-slim-trixie AS builder

COPY --from=ghcr.io/astral-sh/uv:0.10.10 /uv /usr/local/bin/uv
COPY --from=rust:1.97.1-slim-trixie /usr/local/cargo /usr/local/cargo
COPY --from=rust:1.97.1-slim-trixie /usr/local/rustup /usr/local/rustup

RUN apt-get update \
 && apt-get install -y --no-install-recommends gcc libc6-dev \
 && rm -rf /var/lib/apt/lists/*

# RUSTUP_TOOLCHAIN makes rustup use the image's toolchain as is. Without it, rustup reads
# generation/answer-core/rust-toolchain.toml, whose wasm32 target and clippy component this
# minimal image lacks, and downloads them on every uncached build (or fails offline). The
# check before the answer-core build keeps this tag and that file's channel in step.
ENV PATH="/usr/local/cargo/bin:$PATH" \
    CARGO_HOME=/usr/local/cargo \
    RUSTUP_HOME=/usr/local/rustup \
    RUSTUP_TOOLCHAIN=1.97.1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never

WORKDIR /build

# pyo3-build-config reads the interpreter it is given by maturin, which is uv's temporary
# build environment at a path that differs per build; with that path in its output, the pyo3
# crates recompile every time. A config file written from the image's own interpreter takes
# precedence (PYO3_CONFIG_FILE), so the output is the same each build. It is written before
# any first-party source is copied: pyo3-build-config reruns when the file's mtime moves, and
# this layer stays cached across source edits.
RUN python3 - <<'PY' > /build/pyo3-config.txt
import sys, sysconfig
v = sys.version_info
print(f"implementation=CPython\nversion={v.major}.{v.minor}\nshared=true\nabi3=false")
print(f"lib_name=python{v.major}.{v.minor}\nlib_dir={sysconfig.get_config_var('LIBDIR')}")
print(f"executable={sys.executable}\npointer_width=64\nbuild_flags=\nsuppress_build_script_link_lines=false")
PY
ENV CARGO_TARGET_DIR=/cargo-target \
    PYO3_CONFIG_FILE=/build/pyo3-config.txt

# Third-party packages first, from the lockfile alone: only the manifests are copied, and the
# local packages are skipped, so this layer survives every edit to first-party source and the
# wheels come from the uv cache mount instead of PyPI on each build.
# A new first-party package goes on both the COPY list and the skip list; uv fails this layer
# loudly when one is missing, so the lists cannot drift silently.
COPY server/api/pyproject.toml server/api/uv.lock server/api/
COPY ui-foundation/surface/python/pyproject.toml ui-foundation/surface/python/
COPY atlas/retrieval/pyproject.toml atlas/retrieval/
COPY generation/pyproject.toml generation/
COPY generation/answer-core/pyproject.toml generation/answer-core/

WORKDIR /build/server/api

RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen --no-dev --no-editable --no-install-project \
      --no-install-package littlepress-contracts \
      --no-install-package littlepress-atlas \
      --no-install-package littlepress-answer-core \
      --no-install-package littlepress-generation-core

WORKDIR /build

# Copied in dependency order so a change to the service alone does not rebuild the rest.
COPY ui-foundation/surface/python ui-foundation/surface/python
COPY atlas/retrieval atlas/retrieval
COPY generation generation
COPY server/api server/api

WORKDIR /build/server/api

# `--no-editable` puts real wheels in the virtualenv, so the runtime image does not need
# the source trees to stay where the build left them. `--no-dev` keeps the test and lint
# toolchain out of the image.
#
# The local packages are reinstalled explicitly because their versions never change.
# uv keys its build cache on name and version, so a warm cache happily serves a wheel built
# from older source, and the image then starts with code nobody wrote. This was not
# hypothetical: an unpinned run on the host installed a five-day-old Foundation and died on
# `ImportError: cannot import name 'AuthoringLimits'`. Third-party wheels stay cached.
# The answer-core wheel is a Rust build (maturin). Its crate downloads and compiled objects live
# in BuildKit cache mounts, so a change to Python source alone does not recompile the core from
# scratch; the registry mount is locked because two builds on one daemon would race on it.
RUN grep -qx "channel = \"$RUSTUP_TOOLCHAIN\"" /build/generation/answer-core/rust-toolchain.toml \
 || { echo "server/api/Dockerfile pins Rust $RUSTUP_TOOLCHAIN but generation/answer-core/rust-toolchain.toml does not; update both." >&2; exit 1; }
RUN --mount=type=cache,target=/root/.cache/uv \
    --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/cargo-target \
    uv sync --frozen --no-dev --no-editable \
      --reinstall-package littlepress-contracts \
      --reinstall-package littlepress-atlas \
      --reinstall-package littlepress-answer-core \
      --reinstall-package littlepress-generation-core \
      --reinstall-package littlepress-cloud-platform


# The Aegis UI checker (generation/aegis-check) compiles and checks script blocks in answers before
# delivery. It is a Node program, so it is built here and copied into the runtime image with
# the Node binary it was built with. Only the checker and the two packages it links to
# (the Aegis runtime and the contracts) are kept.
FROM node:24-slim AS aegis-check

ENV CI=true \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    NPM_CONFIG_STORE_DIR=/root/.local/share/pnpm/store

WORKDIR /build
RUN corepack enable

# Copy only workspace manifests and lockfiles first so dependency installs survive source edits.
COPY ui-foundation/surface/typescript/package.json ui-foundation/surface/typescript/pnpm-lock.yaml ui-foundation/surface/typescript/pnpm-workspace.yaml ui-foundation/surface/typescript/
COPY ui-foundation/surface/typescript/packages/contracts/package.json ui-foundation/surface/typescript/packages/contracts/
COPY ui-foundation/surface/typescript/packages/renderer-web/package.json ui-foundation/surface/typescript/packages/renderer-web/
COPY ui-foundation/aegis/runtime/package.json ui-foundation/aegis/runtime/
COPY generation/aegis-check/package.json generation/aegis-check/pnpm-lock.yaml generation/aegis-check/pnpm-workspace.yaml generation/aegis-check/

RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    cd /build/ui-foundation/surface/typescript \
 && corepack pnpm install --frozen-lockfile \
      --filter @littlepress/contracts... --filter @littlepress/aegis... \
 && cd /build/generation/aegis-check \
 && corepack pnpm install --frozen-lockfile --prod=false

COPY ui-foundation/surface/LICENSE ui-foundation/surface/NOTICE ui-foundation/surface/
COPY ui-foundation/surface/licenses ui-foundation/surface/licenses
COPY ui-foundation/surface/contracts ui-foundation/surface/contracts
# The catalog validator generator reads the pinned A2UI schemas the Python contracts ship.
COPY ui-foundation/surface/python/src/littlepress_contracts/contracts/a2ui ui-foundation/surface/python/src/littlepress_contracts/contracts/a2ui
COPY ui-foundation/surface/typescript/packages/contracts ui-foundation/surface/typescript/packages/contracts
COPY ui-foundation/aegis ui-foundation/aegis
COPY generation/aegis-check generation/aegis-check

RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    cd /build/ui-foundation/surface/typescript \
 && corepack pnpm --filter @littlepress/contracts run build \
 && corepack pnpm --filter @littlepress/aegis run build \
 && cd /build/generation/aegis-check \
 && corepack pnpm run build \
 && node scripts/ui-check.mjs /build/ui-foundation/aegis/runtime/examples/ui/budget.jsx --out /tmp/budget.js >/dev/null \
 && rm -rf node_modules && corepack pnpm install --frozen-lockfile --prod --prefer-offline \
 && cd /build/ui-foundation/surface/typescript && rm -rf node_modules packages/*/node_modules /build/ui-foundation/aegis/runtime/node_modules \
 && corepack pnpm install --frozen-lockfile --prod --prefer-offline \
      --filter @littlepress/contracts... --filter @littlepress/aegis... \
 && cd /build/generation/aegis-check && node scripts/ui-check.mjs /build/ui-foundation/aegis/runtime/examples/ui/budget.jsx --out /tmp/budget.js >/dev/null


# The formula typesetter (generation/typeset): RaTeX (ratex-wasm) in a Node worker the answer
# compiler keeps running for LP-MDX formulas. Only its production packages are kept. The CJK font
# `\text{}` is drawn with, Noto Sans CJK SC (SIL OFL 1.1, licence beside it), is downloaded here and
# checked against a pinned SHA-256; it is not stored in the repository. The last step typesets one
# formula with CJK text, so an image that cannot draw it never gets built.
FROM node:24-slim AS math-typeset

ENV CI=true \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    NPM_CONFIG_STORE_DIR=/root/.local/share/pnpm/store

WORKDIR /build/generation/typeset
COPY generation/typeset/package.json generation/typeset/pnpm-lock.yaml generation/typeset/pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    corepack enable && corepack pnpm install --frozen-lockfile --prod
COPY generation/typeset/src src
COPY generation/typeset/licenses fonts
COPY generation/typeset/scripts/worker.mjs generation/typeset/scripts/fetch-cjk-font.mjs scripts/
RUN node scripts/fetch-cjk-font.mjs fonts/NotoSansCJKsc-Regular.otf \
 && printf '%s\n' '{"id":1,"tex":"\\text{面积}=\\pi r^2","display":false}' | node scripts/worker.mjs | grep -q '"id":1,"status":"ok"' \
 && rm scripts/fetch-cjk-font.mjs


FROM python:3.13-slim-trixie AS runtime

# A shutdown that never finishes is worse than a slow one, so the service must receive
# SIGTERM directly rather than through a shell.
# LITTLEPRESS_AEGIS_CHECK_DIR is where the answer compiler finds the checker it runs (as a child
# process, with `node` from PATH) for each LP-MDX script block; LITTLEPRESS_MATH_TYPESET_DIR the
# worker that typesets LP-MDX formulas, and LITTLEPRESS_MATH_CJK_FONT the font it draws CJK with.
ENV PATH="/app/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    LITTLEPRESS_HOST=0.0.0.0 \
    LITTLEPRESS_AEGIS_CHECK_DIR=/app/generation/aegis-check \
    LITTLEPRESS_MATH_TYPESET_DIR=/app/generation/typeset \
    LITTLEPRESS_MATH_CJK_FONT=/app/generation/typeset/fonts/NotoSansCJKsc-Regular.otf \
    PORT=8080

RUN useradd --create-home --uid 10001 littlepress
WORKDIR /app

COPY --from=builder --chown=littlepress:littlepress /build/server/api/.venv /app/.venv
COPY --from=aegis-check /usr/local/bin/node /usr/local/bin/node
# Only what the checker runs: its build output, scripts and production dependencies, and the
# built packages it links to, and the guides a model reads before it writes a program. Other sources,
# examples and the runtime spec stay in the build stage.
COPY --from=aegis-check /build/generation/aegis-check/package.json /app/generation/aegis-check/
COPY --from=aegis-check /build/generation/aegis-check/dist /app/generation/aegis-check/dist
COPY --from=aegis-check /build/generation/aegis-check/scripts /app/generation/aegis-check/scripts
COPY --from=aegis-check /build/generation/aegis-check/src/aegis-ui/*.md /app/generation/aegis-check/src/aegis-ui/
COPY --from=aegis-check /build/generation/aegis-check/node_modules /app/generation/aegis-check/node_modules
COPY --from=aegis-check /build/ui-foundation/aegis/runtime/package.json /app/ui-foundation/aegis/runtime/
COPY --from=aegis-check /build/ui-foundation/aegis/runtime/dist /app/ui-foundation/aegis/runtime/dist
COPY --from=aegis-check /build/ui-foundation/aegis/runtime/assets /app/ui-foundation/aegis/runtime/assets
COPY --from=aegis-check /build/ui-foundation/aegis/runtime/node_modules /app/ui-foundation/aegis/runtime/node_modules
COPY --from=aegis-check /build/ui-foundation/surface/typescript/packages/contracts/package.json /app/ui-foundation/surface/typescript/packages/contracts/
COPY --from=aegis-check /build/ui-foundation/surface/typescript/packages/contracts/dist /app/ui-foundation/surface/typescript/packages/contracts/dist
COPY --from=aegis-check /build/ui-foundation/surface/typescript/packages/contracts/node_modules /app/ui-foundation/surface/typescript/packages/contracts/node_modules
COPY --from=aegis-check /build/ui-foundation/surface/typescript/node_modules /app/ui-foundation/surface/typescript/node_modules
COPY --from=math-typeset /build/generation/typeset /app/generation/typeset

USER littlepress
EXPOSE 8080

# Call the same server entrypoint that starts application draining before Uvicorn drains connections.
# See docs/backend-design.md §6.
ENTRYPOINT ["python", "-c", "from littlepress_api.server import run; run()"]
