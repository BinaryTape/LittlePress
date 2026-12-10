<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/vi/exports/logo-white.svg">
  <img src="docs/brand/vi/logo.svg" width="320" alt="LittlePress">
</picture>

# LittlePress

LittlePress is **Open Intelligent UI** for your agent: as your model writes a reply, your agent app renders interactive UI on Web, Android, and iOS instead of static text.

## Build with LittlePress

<a href="integrations/README.md#langgraph-demo">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/third-party/langchain/langchain-lockup-white.svg">
    <img src="docs/brand/third-party/langchain/langchain-lockup-black.svg" width="160" alt="LangChain">
  </picture>
</a>

**[LangChain / LangGraph](integrations/README.md#langgraph-demo)**: connect the Python answer node to your graph and render its output in your app.

**[Google ADK](integrations/README.md#google-adk-demo)**: add the Python answer callback to your ADK agent and render its answers in your app.

## How it works

*Why "LittlePress"?* We **press** raw AI output and tool data into finished, interactive surfaces—**Widgets**, **Reports**, **sandboxed web containers (Aegis)**, and **rich-experience MDX (LP-MDX)**—ready to render in your agent app.

LittlePress turns model output into [A2UI](https://github.com/google/A2UI) and routes user actions back to your agent app:

- **LP-MDX** — LittlePress's restricted MDX that compiles a model's reply directly into live UI, combining charts, forms, maps, and other native UI with an optional **Widget** and **Aegis** programs in one stream.
- **Widget** — an interactive card built from your tool data, usable standalone or attached to an LP-MDX reply.
- **Aegis** — a web sandbox on every platform where model-written mini apps run safely, while everything else stays native UI.
- **Report** — a separate generator for structured, multi-section documents backed by your data.

![LittlePress architecture overview](docs/architecture/overview.svg)

## Try LittlePress

- **[Local Playground](#quick-start)**: try Widgets, LP-MDX answers, Reports, and Aegis programs in your browser. The examples need no model API key.
- **[DeepSeek Harness](integrations/README.md#deepseek-harness)**: add the LittlePress plugin, built from source for now, and your DeepSeek Harness model's answers render with interactive controls.

## Install a client SDK

Use a version listed in [LittlePress Releases](https://github.com/BinaryTape/LittlePress/releases)
for [Web and Python](playground/web/content/docs/en/self-hosted-setup.mdx#client-packages),
[Android and Compose Multiplatform](ui-foundation/android/README.md#install-from-maven-central),
or [Swift Package Manager](ui-foundation/ios/README.md#install-with-swift-package-manager).
The local Playground also builds its SDKs from source.

## Quick start

The local Playground runs on your machine: the generation service, the Playground web app and its backend service, the Atlas component catalog, and the project website, all listening on your own computer. There are no user accounts and no database.

### Prerequisites

macOS or Linux, Git, and the toolchain versions pinned in this repository:

| Tool | Version | Pinned in |
| --- | --- | --- |
| Node.js | 24 (`>=24 <25`) | `mise.toml`, `engines` in each `package.json` |
| pnpm | 11.22.0 (run via Corepack) | `packageManager` |
| uv | 0.10.10 or newer | `mise.toml` |
| Python | 3.13 (managed by uv) | `.python-version` |
| Rust | 1.97.1 with the `wasm32-unknown-unknown` target (via `rustup`) | `generation/answer-core/rust-toolchain.toml` |
| wasm-bindgen CLI | the `wasm-bindgen` version in `generation/answer-core/Cargo.lock` | `generation/answer-core/Cargo.lock` |

If you use [mise](https://mise.jdx.dev), run `mise install` inside the checkout to install Node and uv. Otherwise install them manually, then run `uv python install 3.13` if `uv python find 3.13` finds nothing. Rust is not managed by mise: install [`rustup`](https://rustup.rs), and the first `cargo` run inside `generation/answer-core` installs the pinned toolchain and target. Install the CLI with `cargo install --locked wasm-bindgen-cli --version <version from Cargo.lock>`; `./scripts/doctor.sh` reports a mismatch. The Rust answer core is built by `generation`, `integrations` and `server` checks, so every local setup needs it. Node 25 is not supported because it no longer bundles Corepack, and repository scripts call `corepack pnpm`. Docker, the Android SDK, and Xcode are optional for the steps below.

### Start the local Playground

```bash
git clone https://github.com/BinaryTape/LittlePress.git
cd LittlePress
./scripts/doctor.sh
./scripts/dev.sh --no-native
```

`doctor.sh` verifies the pinned toolchain. The first `dev.sh` run installs locked dependencies and builds the Web renderer before starting the services. Once ready, it prints local loopback HTTP URLs (for example `http://127.0.0.1:<port>/playground/flow/chat-widget` and `/docs`) on free ports, with no proxy setup, certificates, or `sudo`.

Open the printed Playground URL in your browser. The terminal also prints a Playground token for connecting the Android or iOS demo app.

`--no-native` skips the Compose and SwiftUI preview workers. Omit it on macOS with Xcode to compare Web, Compose, and SwiftUI renders of the same Widget side by side. Compose preview also requires an Android SDK (detected automatically from Android Studio or `ANDROID_HOME`).

Press `Ctrl-C` in the launcher terminal to stop the checkout's services. For running multiple checkouts side by side or enabling optional named HTTP routes (`--portless`), see [Running Local Playground](scripts/README.md#running-local-playground-devsh).

### Explore without a model API key

Use the page selector at the top of the Playground sidebar:

- **Widget**: 46 saved Widget presets. Opening a preset renders the saved artifact locally without calling a model; buttons return demo feedback only.
- **LP-MDX**: Sample LP-MDX replies (charts, controls, formulas, `<script-block>` programs), or your own text, with an LP-MDX toggle and live authoring guide viewer. The Playground service streams the reply through the Python SDK and compiles it into UI with no model call.
- **Report**: Saved multi-section reports with table-of-contents navigation and provenance views.
- **Aegis**: Four bundled interactive programs (City Walk, Pelican Rider, Neon Breaker, Snake Garden).

The left rail also opens **Atlas** (`/atlas/`), the component catalog, and **Docs** (`/docs`), the integration guide.

### Enable live generation

Copy `.env.example` to `.env` and set the address, key, and model name for an
OpenAI-compatible endpoint:

```dotenv
LITTLEPRESS_MODEL_BASE_URL=https://api.openai.com/v1
LITTLEPRESS_MODEL_API_KEY=<your-provider-key>
LITTLEPRESS_MODEL=gpt-6-luna
LITTLEPRESS_MODEL_REASONING_EFFORT=low
```

Use `low` with models that support it. Leaving the setting blank uses the
provider's default, which can take much longer to respond.

Run `./scripts/dev.sh` again. Widget, Report, and Aegis use the configured model.
Set `LITTLEPRESS_REPORT_MODEL` if reports need a different model on that endpoint.
See [provider configuration](generation/README.md#model-configuration) for compatible endpoints
and the optional Aegis voice and search keys.

## Integrate LittlePress in your agent app

The integration guide at `/docs` (source in `playground/web/content/docs/en/`) covers deploying the generation service, installing client packages, and using the Widget, Report, and LP-MDX APIs. At a high level:

1. **Run the generation service** where your backend can reach it, either by building `server/api/Dockerfile` from the repository root or by assembling an offline `linux/amd64` bundle (requires Docker 25+; see [Self-hosted setup](playground/web/content/docs/en/self-hosted-setup.mdx)):
   - Server-only bundle: `./scripts/release/build-onprem-package.sh <version>`
   - Server + client SDKs bundle: run `./scripts/release/build-client-artifacts.sh build/client-artifacts-<version>` first, then pass its manifest as the third argument: `./scripts/release/build-onprem-package.sh <version> build/onprem build/client-artifacts-<version>/client-manifest.json`

   Every endpoint except `GET /health` requires `Authorization: Bearer <LITTLEPRESS_TOKEN>`.
2. **Call it from your backend** over HTTP ([OpenAPI](server/contracts/openapi.json)) or through the Python and TypeScript SDKs in [integrations/](integrations/README.md). The SDK's `HostBridge` validates action payloads before dispatching them to your handlers.
3. **Render the artifact** with `@littlepress/web` on the Web, or with the native Compose and SwiftUI SDKs under `ui-foundation/`.

Install the published SDKs with the [installation instructions in the latest release](https://github.com/BinaryTape/LittlePress/releases/latest). They cover Maven Central, npm, PyPI, and Swift Package Manager. For native integration, see the [Android SDK guide](ui-foundation/android/README.md) and the [iOS SDK guide](ui-foundation/ios/README.md).

To try a full Web + Python app, follow the [Web + Python service example](integrations/examples/web-python-service/README.md). Offline bundles ship the same example.

## Repository layout

```text
ui-foundation/   contracts, component catalog, Web and native SDKs, and Aegis runtime
atlas/           component guidance, styles, preview assets, and icon retrieval
generation/      model providers, UI authoring and compilation, and the Aegis checker
integrations/    Python and TypeScript SDKs, HostBridge, harness adapters, and examples
server/          generation HTTP/SSE API, OpenAPI contract, and self-hosted bundle
playground/      local Playground: Widget, LP-MDX, Report, Aegis, Atlas, and /docs
website/         static project website
scripts/         launcher, verification gates, packaging, and boundary checks
docs/            cross-module architecture, ADRs, and brand assets
```

Module ownership and allowed dependencies are defined in [docs/architecture/module-boundaries.toml](docs/architecture/module-boundaries.toml).

## Documentation index

| Document | Contents |
| --- | --- |
| [AGENTS.md](AGENTS.md) | Contributor and coding-agent guidelines |
| [docs/architecture/overview.md](docs/architecture/overview.md) | Delivery boundaries, module ownership, dependency allowlist, and cross-module API index |
| [docs/architecture/surface-pipeline.md](docs/architecture/surface-pipeline.md) | Surface authoring pipeline, pinned A2UI wire protocol, native renderers, and Aegis runtimes |
| [docs/architecture/renderer-visual-contract.md](docs/architecture/renderer-visual-contract.md) | Cross-platform visual measurements and parity rules |
| [docs/brand/README.md](docs/brand/README.md) | Visual identity guidelines and brand asset generation |
| [scripts/README.md](scripts/README.md) | Launcher, verification scope, CI, and packaging commands |
| [ui-foundation/surface/README.md](ui-foundation/surface/README.md) | UI Foundation contracts, component catalog, and Web renderer |
| [atlas/catalog/README.md](atlas/catalog/README.md) | Atlas component guidance, styles, assets, and icon matching |
| [generation/README.md](generation/README.md) | Generation workflows for Widget, Report, and LP-MDX |
| [integrations/README.md](integrations/README.md) | Python and TypeScript SDKs, HostBridge, and harness adapters |
| [server/README.md](server/README.md) | Generation API, OpenAPI contract, and self-hosted deployment |
| [playground/README.md](playground/README.md) | Local Playground pages, preview workers, and `/docs` |
| [Android SDK](ui-foundation/android/README.md) and [iOS SDK](ui-foundation/ios/README.md) | Native integration, demo apps, and verification |

## Contributing

[VERSION](VERSION) records the release used by the packages in this checkout. See [scripts/README.md](scripts/README.md#contracts-brand-assets-and-preview-images) for updating it.

Read [AGENTS.md](AGENTS.md) for module ownership, toolchain rules, coding conventions, and PR checklists. See [Contributors](#contributors) for project maintainers.

All standard checks run locally from the repository root without calling paid models:

```bash
python3 scripts/ci/check-repo-boundaries.py   # module boundaries and dependency rules
./generation/scripts/check.sh              # single-module check (each module has scripts/check.sh)
./scripts/ci/check.sh                    # full gate, including Android and Apple builds
```

See [scripts/README.md](scripts/README.md) for choosing the right checks for a change.

## License

LittlePress is licensed under the [Apache License 2.0](LICENSE). Third-party assets and bundled runtimes retain their respective licenses, listed in [NOTICE](NOTICE). The license does not grant rights to use the LittlePress name or logos.

## Contributors

BinaryTape maintains LittlePress. El Zhang (@2BAB) created it and maintains it with Seiko (@qdsfdhvh).
