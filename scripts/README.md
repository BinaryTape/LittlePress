# Development and Verification Scripts

All commands below assume the Git repository root as the working directory.

## Getting Started

```bash
./scripts/doctor.sh
./scripts/bootstrap.sh
./scripts/dev.sh
```

- `doctor.sh` verifies the pinned toolchain.
- `bootstrap.sh` builds local packages, installs locked dependencies for the Web workspace, Foundation, and Python services, and builds the Aegis program checker (`generation/aegis-check`).
- `dev.sh` starts all local Playground services for the current worktree (`Ctrl-C` stops the instance cleanly).

Both `bootstrap.sh` and `dev.sh` build TypeScript contracts, the Web renderer, and the optional `@littlepress/aegis` package, then verify tarball integrity against `playground/web/pnpm-lock.yaml`. `./scripts/release/pack-renderer-web.sh` builds renderer workspace dependencies automatically. To repackage only the optional Aegis runtime for Playground, run `./scripts/release/pack-aegis-runtime.sh` and update `playground/web/pnpm-lock.yaml` if the archive bytes change.

Both scripts also prepare the Aegis program checker through `generation/aegis-check/scripts/build.sh`: `bootstrap.sh` always rebuilds it, and `dev.sh` reinstalls or rebuilds it only when its lockfile or `package.json` changed or `generation/aegis-check/scripts/build-state.mjs` reports the build as not fresh. If the checker fails to build, `bootstrap.sh` still finishes every other step and then exits with an error. The Playground Aegis assistant checks every generated program with it. Before calling a model for a screen, the service runs `build-state.mjs --probe`, which also loads the built checker; if the checker is not built, its last build failed, or a module it needs is missing, the screen fails without a model call and the page banner says which (for example `This interface was not built: the checker is not built; run ./scripts/bootstrap.sh`). `dev.sh --client-manifest` does not build the checker, so run `bootstrap.sh` once first; the service logs a warning when the build is older than its inputs.

### Toolchain Versions

- **Node.js 24:** Pinned in root `mise.toml`, checked by `scripts/doctor.sh`, configured in CI (`node-version: "24"`), and declared in `engines.node` (`<25`). Node 25 no longer bundles Corepack, and repository scripts invoke `corepack pnpm`. `pnpm` versions come from each `package.json`'s `packageManager` field rather than `mise.toml`; every module pins the same version. Scripts that run `corepack pnpm --dir <module>` from the repository root, which has no `package.json`, start Corepack's global default pnpm, so that default must match the pin: run `corepack install -g pnpm@<version>`. `doctor.sh` checks both, and CI runs `corepack prepare pnpm@<version> --activate`.
- **uv 0.10.10+:** Pinned in `mise.toml` to match CI (`setup-uv`) and verified by `doctor.sh`.
- **Rust 1.97.1 + `wasm32-unknown-unknown` + `wasm-bindgen` CLI:** The channel and target are pinned in `generation/answer-core/rust-toolchain.toml` (installed through `rustup`). The `wasm-bindgen` CLI must match the version in `generation/answer-core/Cargo.lock`; install it with `cargo install --locked wasm-bindgen-cli --version <version>`. `doctor.sh` verifies all three.

### Maintenance Scripts

Run Widget benchmarks directly through Generation Core:

```bash
uv run --directory generation python scripts/run-widget-benchmark.py \
  --providers deterministic --scenario flight-status --workers 1 \
  --output-dir /absolute/new/path/to/results
```

Verify or regenerate deterministic Report presets through Playground and a running API server:

```bash
uv run --directory playground/service python scripts/bake_report_presets.py --check
LITTLEPRESS_API_KEY=<local-token> \
  uv run --directory playground/service python scripts/bake_report_presets.py \
  --deterministic --api http://127.0.0.1:8000
```

Offline runs do not read `.env` or incur model spend. Remote benchmarks and `--generate --yes-spend` call live providers and require explicit authorization.

## Running Local Playground (`dev.sh`)

```bash
./scripts/dev.sh
./scripts/dev.sh --portless   # Optional named HTTP routes and worktree dashboard
./scripts/dev.sh --list       # Inspect running worktree instances without starting services
```

By default, each service binds to an available port on `127.0.0.1`, and the launcher prints the loopback HTTP URLs for Playground and Docs (Atlas lives under `/atlas/` on Playground, and the website links to this checkout's Playground).

| Service | Role |
| --- | --- |
| Playground Web | Chat Widget, LP-MDX, Report, Aegis, Atlas, and `/docs` |
| Playground Python & Atlas service | Internal backends proxied by Playground Web |
| Website | Static marketing site linked to this checkout's Playground |
| Generation API | `server/api` process (in-memory run store, no database) |
| Compose & SwiftUI preview workers | Native mobile preview renderers on macOS |

Key launcher behaviors:

- Re-running in an already-active checkout prints existing URLs before installing or building. Multiple worktrees can run side by side.
- `--no-native` skips Compose and SwiftUI workers (automatic on non-macOS hosts). Compose requires an Android SDK; SwiftUI requires Xcode.
- `--portless` is optional and gives worktrees in the same repository named HTTP routes and a worktree dashboard using a repository-local HTTP proxy (`littlepress-dev/portless-http` under the Git common directory) on an unprivileged port (`1024–65535`). Portless is pinned in `scripts/dev-tools` and auto-installed on first opt-in run without touching certificates, `/etc/hosts`, or other Portless proxies.
- `Ctrl-C` stops only the current instance and its child processes without stopping other instances or an optional Portless proxy. Failed optional services (website or native workers) keep their port reserved with a `503` placeholder.
- Open the printed Playground address directly. The service checks that browser requests come from that instance's loopback address. The terminal prints a separate Playground token for the demo apps and for browser access with `--portless`.
- Private npm tarballs are normalized by `scripts/release/normalize-npm-archive.py` (pinning the gzip OS byte to `3`) so macOS and Linux produce identical lockfile hashes.

### Stop the Portless proxy

The proxy and dashboard stay up after a checkout stops. Portless can listen on
network interfaces beyond loopback. The proxy does not add a Playground token to requests.

After stopping the checkouts, run this from the repository whose proxy you want to stop:

```bash
repo_git_dir="$(git rev-parse --path-format=absolute --git-common-dir)"
PORTLESS_STATE_DIR="$repo_git_dir/littlepress-dev/portless-http" \
  PORTLESS_SYNC_HOSTS=0 corepack pnpm --dir scripts/dev-tools exec portless proxy stop
```

### Running Playground Against a Client Artifact Batch

Build a clean client artifact batch (Python contracts wheel, Python SDK wheel, TS contracts tarball, TS SDK tarball, and Web renderer tarball):

```bash
./scripts/release/build-client-artifacts.sh /absolute/path/to/new-client-output
```

Start Playground from a clean checkout matching the manifest's `source_commit`:

```bash
./scripts/dev.sh --no-native \
  --client-manifest /absolute/path/to/new-client-output/client-manifest.json \
  --artifact-repo /absolute/path/to/clean-source-checkout
```

Before installing or starting services, `scripts/release/validate-client-artifacts.py` verifies all five artifact roles, `source_commit`, package names/versions, sizes, and SHA-256 hashes. Playground installs the four artifacts it consumes (Foundation wheel, Python SDK wheel, TS contracts tarball, Web renderer tarball) and records provenance JSON under `build/playground-artifact-runtime/` via `scripts/release/record-client-installation.py`.

To record matching installation provenance for an installed `integrations/examples/web-python-service` checkout:

```bash
LP_TOOLS_PYTHON=$(uv python find "$(cat .python-version)")
"$LP_TOOLS_PYTHON" scripts/release/record-client-installation.py \
  --repo /absolute/path/to/clean-source-checkout \
  --manifest /absolute/path/to/client-output/client-manifest.json \
  --python /absolute/path/to/installed-service/.venv/bin/python \
  --web /absolute/path/to/installed-frontend \
  --output /absolute/path/to/customer-installation-proof
```

Run cross-app pixel and action acceptance once both Playground and the example app are running against the same `engine=offline` API:

```bash
LITTLEPRESS_CROSS_APP_PLAYGROUND_URL=http://127.0.0.1:5175 \
LITTLEPRESS_CROSS_APP_CUSTOMER_URL=http://127.0.0.1:5173 \
LITTLEPRESS_CROSS_APP_CUSTOMER_PROVENANCE=/absolute/path/to/customer-installation-proof \
LITTLEPRESS_CROSS_APP_CUSTOMER_EXAMPLE=/absolute/path/to/delivery/examples/web-python-service \
LITTLEPRESS_CROSS_APP_CUSTOMER_PYTHON=/absolute/path/to/delivery/examples/web-python-service/.venv/bin/python \
LITTLEPRESS_CROSS_APP_CUSTOMER_SAVED_DIR=/absolute/path/to/isolated-acceptance-saved-results \
corepack pnpm --dir playground/web accept:cross-app
```

Evidence (PNGs, provenance, canonical JSON hashes, and action receipts) is written to `build/i-delivery/cross-app/evidence.json`.

### Starting Individual Services Manually

```bash
uv run --directory playground/service uvicorn littlepress_playground.main:app --reload --port 8200
corepack pnpm --dir playground/web dev
uv run --directory atlas/retrieval python ../catalog/serve.py 8123
./playground/compose-preview/scripts/dev-compose-preview.sh
```

- Manual Playground URL: `http://localhost:5175/playground/flow/chat-widget` (Aegis at `/playground/aegis`, Atlas at `/atlas/`, docs at `/docs`).
- Atlas `serve.py` launches the thin Node.js backend via `exec` (see [Atlas Local Server](../atlas/catalog/README.md)).
- Compose preview runs on loopback JVM port `8210` (`--no-build` skips rebuilding when artifacts exist; see [Playground](../playground/README.md)).
- SwiftUI preview runs on macOS loopback port `8211`:

```bash
LITTLEPRESS_PLAYGROUND_ENV=local-debug LITTLEPRESS_LOCAL_NATIVE_PREVIEW=1 ./playground/swiftui-preview/scripts/dev-swiftui-preview.sh
```

See [SwiftUI Preview Worker](../playground/README.md#native-previews) for platform constraints.

## Configuration

Copy `.env.example` to `.env` for local live-model testing; never commit or log secrets. See [Provider Configuration](../generation/README.md#model-configuration).

## Verification

### Scoping Local Checks

Choose checks based on what the change affects:

| Change Type | Recommended Local Checks |
| --- | --- |
| Docs, agent rules, or skills | Run `python3 scripts/ci/check-doc-paths.py` and review diffs. Do not trigger mobile builds or paid model calls. |
| Single-module internal logic | Run targeted unit/contract tests first, then the module's check script (e.g., `./generation/scripts/check.sh`). |
| User-visible behavior, layout, or components | Module checks plus browser/screenshot verification of affected flows. Add keyboard/accessibility checks for real renderer or component semantics changes. |
| Directory moves or scoped cross-module changes | Check affected modules, direct consumers, and `scripts/ci/check-repo-boundaries.py`. |
| Shared contracts, global build chain, or wide impact | Run `./scripts/ci/check.sh`. |
| Live model quality or real harness host checks | Run explicitly authorized live checks and keep evidence; deterministic tests do not verify live model quality. |

Always run Python tests with `--directory <module>` rather than `--project` so relative paths and module caches stay inside the owning module.

### Module and Full Gates

```bash
./scripts/ci/check.sh
./ui-foundation/surface/scripts/check.sh
./atlas/scripts/check.sh
./generation/scripts/check.sh
./integrations/scripts/check.sh
./server/scripts/check.sh
./scripts/ci/cloud.sh    # server/scripts/check.sh + self-hosted installer tests (requires Docker Compose v2)
./website/scripts/check.sh
./playground/scripts/check.sh
./playground/compose-preview/scripts/check-compose-preview.sh
./scripts/ci/check-m3-integration.sh
```

`./scripts/ci/check.sh` invokes three CI scripts in order:

```bash
./scripts/ci/core.sh     # Boundaries, doc paths, dependency age, Python/TS module gates, M3 integration, package isolation
./scripts/ci/android.sh  # Android sample, SDK tests, Compose preview
./scripts/ci/apple.sh    # SwiftUI preview, LittlePress Swift package tests, iOS demo build, Kotlin/Native iOS check
```

Key integration and container checks:

- `check-m3-integration.sh` starts a local API on an ephemeral port and runs real Generation Core, HTTP/SSE, `DshAdapter`, Playwright-mounted `A2uiSurface` button clicks, TypeScript and Python `HostBridge` validation, and `CloudReportClient` flows using `engine=offline`.
- `check-package-isolation.sh` builds Python wheels/sdists and npm tarballs, installs them into clean isolated environments (Python 3.11 and 3.13, React 18.3.1 and 19.3.0), rejects `workspace:`/`link:`/`file:` leaks, and verifies client wheels contain no compiler/LPML internals.
- `scripts/ci/image.sh` (requires Docker, `curl`, `jq`) builds `server/api/Dockerfile`, verifies startup fails without `LITTLEPRESS_TOKEN`, starts a container with a random token, checks `/health`, verifies `401` on unauthenticated `/v1/catalogs`, and runs offline Widget generation, data refresh, and Report generation.
- `scripts/release/check-onprem-live.sh` (requires Docker) tests `engine=live` against the self-hosted API image and a local fake Chat Completions endpoint (`scripts/release/onprem/fake_provider.py`) with secrets loaded from `LITTLEPRESS_SECRETS_DIR`, confirming sync/streaming reports, provider error mapping, offline independence, and zero key leaks.

### Building and Testing Self-Hosted Offline Packages

Build a `linux/amd64` rehearsal package from a clean committed checkout (requires Docker 25+ and `jq`):

```bash
./scripts/release/build-onprem-package.sh rehearsal-1
```

To bundle client artifacts and the `integrations/examples/web-python-service` example from the same clean commit:

```bash
./scripts/release/build-client-artifacts.sh build/client-artifacts-1
./scripts/release/build-onprem-package.sh rehearsal-1 build/onprem \
  build/client-artifacts-1/client-manifest.json
```

The source example installs `@littlepress/web` and `littlepress-integrations` from npm and PyPI. In the bundle, `scripts/release/onprem/pin_example_renderer.py` points the copied frontend's `pnpm-workspace.yaml` and `pnpm-lock.yaml` at the bundled renderer tarball; every other locked dependency stays unchanged. `set-version.py` leaves the example's LittlePress dependency pins on the latest published release; `scripts/ci/tests/test_example_pins.py` keeps those pins in agreement, and `integrations/scripts/check-example-published.sh` (run by `integrations/scripts/check.sh`) installs and tests the example from the registries the way a clone does.

Outputs are written to `build/onprem/` (`.tar` and `.tar.sha256`). Pass `LP_ALLOW_DIRTY_REHEARSAL=1` only for local dirty-tree server-only rehearsals (`manifest.json` records `source_dirty: true`); full client-artifact bundles always require a clean checkout. See [`server/infra/onprem/bundle/README.md`](../server/infra/onprem/bundle/README.md) for operator installation commands.

To test the client artifact batch in the M3 integration check, pass `LITTLEPRESS_CLIENT_MANIFEST=<path> ./scripts/ci/check-m3-integration.sh`.

For isolated offline verification on Linux amd64 (also runnable via the manual `onprem_offline` GitHub Actions option), run `./scripts/release/check-onprem-package-offline.sh`, which spins up an empty Docker/containerd namespace with no outbound routing and validates installation, `check`, `401` enforcement, container recreation, and `recover token`.

### CI Path Filtering

`.github/workflows/checks.yml` runs a `changes` job using `.github/ci-paths.yml` (`dorny/paths-filter` with `some-with-excludes`), followed by parallel `core`, `android`, `apple`, and `image` jobs, summarized by `ci-ok`. `ci-ok` passes only when every job the run needed succeeded, so a job that never got a runner blocks the merge; rerun it. Weekly Monday 03:00 UTC runs and manual `workflow_dispatch` runs execute the full matrix. Pull requests run the filtered matrix only when their base is `main` or an `integration/**` branch; stacked PRs targeting other branches do not run it.

- Ordinary `.md` / `.mdx` edits run `core` boundary checks, `scripts/ci/check-doc-paths.py`, and root script tests (`scripts/ci/tests`).
- Mobile-only changes (`ui-foundation/android/**` or `ui-foundation/ios/**`) run fast fixture and preview-catalog freshness checks in `core` without cascading through backend and web suites.
- The Apple and Android jobs rebuild the native answer compiler and browser checker when their Rust or checker inputs change. Apple runs the Swift package tests. Android assembles the two AARs, their instrumentation APKs, and the demo APK. Run the instrumentation tests on an emulator or device with the commands in [the answer core guide](../generation/answer-core/README.md#on-device-answers-on-android).
- Dependency-age checks (`scripts/ci/check-*-package-age.py`) and `scripts/ci/check-package-isolation.sh` run on manifest/lockfile changes (`deps` filter) and full runs.
- `scripts/dev.sh`, `playground/compose-preview/scripts/dev-compose-preview.sh`, and `playground/swiftui-preview/scripts/dev-swiftui-preview.sh` trigger only their respective consumers; changes to `.github/workflows/**`, `.github/ci-paths.yml`, or other non-Markdown files under `scripts/**` trigger a full run.

Files explicitly consumed by tests or builds (tracked in `.github/ci-paths.yml`):

| Document | Why CI checks its owning module |
| --- | --- |
| `server/api/tests/fixtures/widget-request.json` | Tests send this request to the offline engine, and the server bundle ships it as `examples/widget.json`. |
| `playground/web/README.md` | Tests verify documented workspace capabilities and local debug boundaries. |
| `playground/web/content/docs/en/**` | English-only `/docs` pages compiled by the Web build; tests validate internal links and execute embedded code examples. |
| `generation/src/littlepress_generation/widget/README.md` | Tests extract and compile Widget and Action examples. |
| `ui-foundation/surface/typescript/packages/renderer-web/README.md` | Packed into the `@littlepress/web` tarball, affecting frozen tarball integrity in `website`. |
| `atlas/catalog/assets/fonts/OFL-1.1.txt`, `atlas/catalog/README.md`, `atlas/catalog/README.md`, `docs/brand/README.md` | Referenced by the Atlas asset manifest validator (checked on add/delete/rename). |

### Self-Hosted CI Runners

Runner labels are configured via repository variables `LINUX_RUNS_ON` (default `ubuntu-latest`) and `MAC_RUNS_ON` (default `macos-latest`). Notes for self-hosted machines:

1. Use a dedicated account or VM, and never attach self-hosted runners to a public repository accepting untrusted PRs.
2. Put `ANDROID_HOME` and `JAVA_HOME` (JDK 21) in the runner's `.env` file, since launchd/systemd services do not load interactive shell profiles.
3. Pre-install Xcode (macOS), JDK 21, Android SDK (`platform-tools`, `platforms;android-36`, `build-tools;36.0.0`), Docker (for `core`, `android`, `image`), and `libegl1` on minimal Linux arm64 hosts (needed by Skiko). On Linux arm64 runners, enable x64 container emulation (e.g., `binfmt` for Rosetta with `--fix-binary yes`) because Compose preview image smoke runs `linux/amd64`.
4. On Ubuntu runners, disable `unattended-upgrades` / `apt-daily` timers and configure `needrestart` to list-only so `playwright install --with-deps` does not collide with `apt` locks or restart the runner mid-job.

## Client SDK releases

Use the [client SDK release guide](release/README.md) to rehearse a version,
publish the reviewed packages, and prepare its GitHub Release.

## Common Failures and Fixes

| Symptom | Cause | Fix |
| --- | --- | --- |
| `mise ERROR No version is set for shim: corepack` | Active Node is 25+ (Corepack removed) | Switch to Node 24 (`mise.toml`); verify with `./scripts/doctor.sh` |
| `ERR_PNPM_BAD_PM_VERSION` from `pack-*.sh` or another root-level script | Corepack's global default pnpm differs from the modules' `packageManager` pin | Run `corepack install -g pnpm@<version>` with the version `./scripts/doctor.sh` reports |
| `ERR_PNPM_TARBALL_INTEGRITY` on `littlepress-web-*.tgz` | Renderer source or styles changed without updating frozen lockfile hashes | Re-run `./scripts/release/pack-renderer-web.sh` and update lockfiles in `playground/web` and `website` |
| Browser tests report `naturalWidth === 0` on device frames | Atlas data service (`8123`) is not running | `test:render` starts Atlas automatically unless `LITTLEPRESS_PLAYGROUND_TEST_BASE_URL` is set; start Atlas manually when using an external URL |
| Preview reports origin not allowed | Cross-origin preview POST from an unlisted origin | Open via the Playground URL printed by `dev.sh`, or set `LITTLEPRESS_PLAYGROUND_ORIGINS=<origin>` when starting manually |
| `Compose preview worker is offline` | Playground service (`8200`) or Compose worker (`8210`) is not running | Run `./scripts/dev.sh` or `./playground/compose-preview/scripts/dev-compose-preview.sh` |
| `TypeScript parameter property is not supported in strip-only mode` | Node type-stripping tests import `.ts` files directly | Declare class fields explicitly instead of using `constructor(readonly x: T)` in `playground/web/src` |

## Contracts, Brand Assets, and Preview Images

- **Release and format versions:** Root [`VERSION`](../VERSION) sets the release number across Python wheels, npm packages, Android/Compose, and Swift SDKs. Run `uv run --no-project --python 3.13 python scripts/release/set-version.py --set <version>` to update first-party version fields, rebuild local archives, and refresh lockfiles (CI verifies consistency with `--check`). Release bumps leave wire/format markers (`/v1`, `contract_version: "1.0"`, A2UI `v1.0`, catalog `1.0.0`, `littlepress.theme/1`, `PLAN_VERSION = 1`) unchanged.
- **Contracts and catalog:** `ui-foundation/surface/scripts/export-contracts.py` exports cross-language Foundation contracts, and `ui-foundation/surface/scripts/export-catalog.py` exports the A2UI wire catalog (`uv run --directory ui-foundation/surface/python python ../scripts/export-catalog.py --check`).
- **Agent instructions:** Shared rules live in root `AGENTS.md` (`CLAUDE.md` and `GEMINI.md` import it). Project skills live in `.agents/skills/` (`.claude/skills` symlinks to it).
- **Brand assets:** Edit the single geometry source `docs/brand/vi/logo.svg`, then run `uv run --no-project --python 3.13 python scripts/brand/generate-vi-assets.py` followed by `uv run --no-project --python 3.13 python scripts/brand/generate-brand-assets.py` (both support `--check`; requires `rsvg-convert`; see [Brand and VI](../docs/brand/README.md)).
- **Compose preview images:** `playground/compose-preview/scripts/build-compose-preview-image.sh TAG` builds the Linux x64 Compose preview worker image (requires JDK 21 and Android SDK), verified by `playground/compose-preview/scripts/check-compose-preview-image.sh`; with `CI` set, the check builds under per-run tags and removes exactly those images afterwards, because a self-hosted runner keeps its Docker store between jobs. `playground/compose-preview/scripts/build-compose-preset-previews.sh IMAGE OUTPUT` pre-renders public Widget preset PNGs and a provenance manifest using the built image.
