# Monorepo Architecture and Delivery Boundaries

This document is the human-readable reference for LittlePress licensing, delivery boundaries, module ownership, allowed dependencies, and cross-module APIs. The machine-enforced registry is [`module-boundaries.toml`](module-boundaries.toml), checked by `scripts/ci/check-repo-boundaries.py`.

Product goals live in [README.md](../../README.md) and the surface authoring and rendering pipeline lives in [surface-pipeline.md](surface-pipeline.md). Exact types, schemas, and commands live in each module's own README and contract files.

## 1. Open-source delivery and deployment model

All first-party LittlePress code is licensed under [Apache-2.0](../../LICENSE) in a single monorepo. Third-party assets, fonts, icons, schemas, and bundled runtimes retain their original licenses, recorded in [NOTICE](../../NOTICE). Standalone packages built from the repository each carry `LICENSE` and their own `NOTICE`.

LittlePress ships one generation service (`server/api/Dockerfile`) and one OpenAPI contract (`server/contracts/openapi.json`) for both local and production modes:

- **Local Playground**: Developers run the generation service, Playground, Atlas, and `/docs` locally via `./scripts/dev.sh`. There are no user accounts, billing, or external databases; services bind to `127.0.0.1` and share a single bearer token (`LITTLEPRESS_TOKEN`).
- **Self-hosted production**: Teams deploy the same container image (or the offline `linux/amd64` bundle built with `./scripts/release/build-onprem-package.sh`) in their own infrastructure with their own model provider keys and `LITTLEPRESS_TOKEN`.

Run state lives in process memory (bounded by count and TTL; restarts clear all runs). The Host application persists any generated artifacts it wants to keep. The public website (`website/`) is purely static with no backend dependency.

Generation runs only inside the generation service (`generation` behind `server/api`). Client SDKs and harness adapters call the service over HTTP/SSE and never bundle Widget or Report prompts, LPML compilers, or local fallback generation. Harness adapters translate between a host agent framework's tool calls, render slots, and action callbacks while delegating UI generation to the service; business actions always return to the Host for authorization and execution.

The Answer compiler is the exception. It is deterministic and calls no model, so it also runs outside the service, together with its authoring guide: in process in the DSH plugin (`@littlepress/generation-answer`), and on the device through `LittlePressLocalAnswers` (iOS) and `local-answers` (Android). All of them wrap the Rust core that the service runs; see [answer-rust-core.md](answer-rust-core.md).

Aegis Live is the second exception, and exists only in the demos. Its agent has a model write Aegis programs outside the generation service: the Playground service calls the model from `playground/service/src/littlepress_playground/aegis_live/`, and the Android and iOS demo apps call an OpenAI-compatible `/chat/completions` endpoint with the user's own key. Each of them runs the program through the Aegis checker and lets the model repair it once. Aegis Live is not part of `/v1` or of any published package.

## 2. Public API levels

"Public" here means **allowed as a cross-module dependency**, independent of repository visibility:

| Level | Allowed consumers | Compatibility rule |
| --- | --- | --- |
| **External API** | Partners, harness hosts, and LittlePress modules | Versioned, documented, with explicit error semantics and compatibility policy |
| **Module API** | Other LittlePress modules listed in the allowlist | Single owner, explicit package/module entry point, contract tests; no deep imports |
| **Private** | Owning module only | May change freely; other modules must never import or rely on it |

Any symbol, file, schema, route, CLI, or generated artifact not registered as an External API or Module API is Private.

## 3. Module ownership

| Module | Directory | Sole responsibility | Explicitly out of scope |
| --- | --- | --- | --- |
| `ui-foundation` | `ui-foundation/` | Wire contracts, component catalog, style presets, runtime icons, A2UI runtime, bindings, local calculations, typed Host actions, Web/Compose/SwiftUI renderers, and optional Aegis runtimes | LPML parser/compiler, Atlas authoring guidance, model prompts, generation server, harness SDKs |
| `atlas` | `atlas/` | Per-component authoring guidance, recipes, data-shape docs, semantic icon retrieval, preview assets, and Atlas Lab data/server | Wire component contracts, runtime icons/styles, LLM providers, Host action execution, core renderers |
| `generation` | `generation/` | Provider adapters, Python LPML parser/compiler/projection, Widget and Report workflows, the Answer compiler (one Rust core with Python, WebAssembly, and on-device bindings), QA/repair, cost table, and Aegis static checker | HTTP auth, UI renderers, harness SDKs |
| `integrations` | `integrations/` | Python and TypeScript API clients, `HostBridge`, `AnswerStream`, LangChain and Google ADK adapters, and DSH adapter/plugin | UI primitives, LPML compilers, server code, private prompts |
| `server` | `server/` | HTTP/SSE generation API (`/v1`), OpenAPI contract, shared-token auth, in-memory run store, internal diagnostics endpoint, and self-hosted delivery bundle | UI rendering, harness-specific plugins, provider internals |
| `playground` | `playground/` | Local Playground web app (`Widget`, `LP-MDX`, `Report`, `Aegis`, `/atlas/`, `/docs`), thin Python service with the Aegis Live agent, and Compose/SwiftUI preview workers | Production partner API, public contracts, reusable business logic |
| `website` | `website/` | Static public project website | Model calls, user data, Playground, Atlas, or `/docs` |

Repository-level roots:

- `scripts/`: dev launcher (`dev-services.py`, `dev.sh`), verification gates (`check.sh`), client/self-hosted packaging, boundary and doc-path checkers, and `scripts/dev-tools/` (pins Portless 0.14.0 for local development only).
- `docs/`: cross-module architecture and rendering contract (`docs/architecture/`), and visual identity and assets (`docs/brand/`).

No ownerless `shared/` directory is permitted. Every new contract, schema, or asset belongs to exactly one module above.

## 4. Client deliverables and platform order

Packages are grouped by consumer rather than 1-to-1 with internal modules:

| Consumer | Deliverable |
| --- | --- |
| Self-hosted operator | Container image (`server/api/Dockerfile`) or offline `linux/amd64` bundle (`./scripts/release/build-onprem-package.sh`) |
| Application backend | Python SDK (`littlepress-integrations`) or TypeScript SDK (`@littlepress/integrations`), or direct HTTP against `server/contracts/openapi.json` |
| Web frontend | `@littlepress/web` (full component renderer + styles) and optional `@littlepress/aegis` |
| Mobile frontend | Android Compose SDK (`ui-foundation/android`) and iOS SwiftUI SDK (`ui-foundation/ios`), with optional Aegis and image-loader modules |

Packages are built from source via `./scripts/release/build-client-artifacts.sh` and verified in isolated install checks without workspace path dependencies. The [SDK release workflow](../../scripts/release/README.md) verifies packages for npm, PyPI, and Maven Central. The on-device Answer libraries in `generation/answer-core/swift` and `generation/answer-core/android` are not among these packages; an app builds them from source.

New cross-platform capabilities ship and verify on Web first, then roll out to Compose and SwiftUI. Web renderers require no login, send no telemetry, and work offline against any valid artifact.

## 5. Allowed cross-module dependencies

Dependencies not listed below (and in `module-boundaries.toml`) are forbidden. Third-party libraries cannot be used to tunnel around module boundaries.

| Consumer | Provider | Channel | Allowed APIs |
| --- | --- | --- | --- |
| `atlas` | `ui-foundation` | Package / versioned contract | `foundation.surface-contract`, `foundation.catalog-contract` |
| `generation` | `ui-foundation` | Package / versioned contract | `foundation.generator-contract`, `foundation.surface-contract`, `foundation.catalog-contract`, `foundation.host-action-contract`, `foundation.host-component-contract` |
| `generation/aegis-check` | `ui-foundation` | Built contracts `/aegis`, `/aegis-runtime`, `/aegis-ui-runtime` and `@littlepress/aegis/trial` | `foundation.aegis-contract`, `foundation.aegis-runtime`, `foundation.aegis-ui-runtime` (types, deterministic validation, headless trial only) |
| `generation` | `atlas` | Package / versioned artifact | `atlas.catalog-provider`, `atlas.context-provider` |
| `integrations` | `ui-foundation` | Built package | Python: `foundation.generator-contract`, `foundation.surface-contract`, `foundation.host-action-contract`; TS: contract types, validation, and renderer |
| `integrations` | `server` | HTTP / SSE only (no server imports) | `cloud.generation-api` |
| `integrations` (DSH plugin) | `ui-foundation` | Package internal entry | `foundation.renderer-web` (`@littlepress/web/internal/dsh`) |
| `integrations` (DSH plugin) | `generation` | Local package `generation/answer` only | `generation.answer-compiler` (`@littlepress/generation-answer`) |
| `server` | `ui-foundation` | Package / versioned contract | `foundation.generator-contract`, `foundation.surface-contract`, `foundation.host-action-contract` |
| `server` | `generation` | Python top-level package exports only | `generation.surface-generator`, `generation.capabilities`, `generation.data-update`, `generation.report-generator`, `generation.answer-compiler`, `generation.inference-settings`, `generation.internal-diagnostics` |
| `playground/scripts/export-demo-samples.py` | `generation`, `integrations`, `playground` | Installed packages + read-only sample files | `compile_answer_artifact`, `AnswerStream`, `playground.answer-samples`, `playground.report-presets` |
| Android and iOS demo apps (`ui-foundation/android/demo-app`, `ui-foundation/ios/DemoApp`) | `ui-foundation`, `generation`, `playground` | Gradle projects, local Swift packages, bundled asset files | Native renderer and Aegis SDKs, on-device libraries of `generation.answer-compiler` and `generation.aegis-ui-check`, demo assets from [section 7](#7-demo-asset-boundaries) |
| `website` | `ui-foundation` | Packed npm tarball (`scripts/release/pack-renderer-web.sh`) | `@littlepress/web` (`A2uiSurface`, `readA2uiSurfaceState`, `styles.css`) |
| `playground` | `ui-foundation`, `atlas`, `integrations`, `server`, `generation` | Public package entries, built Kotlin/Swift artifacts, Atlas HTTP read API, Python SDK over `/v1`, optional `/internal/diagnostics` HTTP, Aegis checker CLI as a child process | Foundation contracts/renderer/native previews, `foundation.relationship-graph-web`, `atlas.lab-data`, `integrations.cloud-client`, `cloud.internal-diagnostics`, `generation.aegis-ui-check` (never imports `generation` code) |

Additional boundary rules:

- `ui-foundation` exports the complete wire catalog, runtime icons, and style presets without reading `atlas/`. `atlas/` merges its authoring guidance by component ID.
- LLM provider SDKs live only in `generation`; harness-specific SDKs live only in `integrations`. The one exception is the Aegis Live agent in `playground/service`, which uses `langchain-openai`, `google-genai`, and `langgraph` (see [section 1](#1-open-source-delivery-and-deployment-model)).
- For `generation`, other Python modules may only import from the top-level `littlepress_generation` namespace (`python_api_top_level_only`), never subpackages such as `littlepress_generation.lpml.*`.
- Native mobile SDKs (`ui-foundation/android/sdk-*`, `ui-foundation/ios/LittlePressSDK`) depend only on `ui-foundation` contracts and bundled assets; they never import `atlas/`, `generation/`, or `playground/`.
- Optional native URL image loaders (`ui-foundation/android/sdk-images-coil`, `ui-foundation/ios/LittlePressKingfisher`) depend on the renderer's `WidgetImageLoader` protocol; the base renderers have no network or image-library dependency.
- Preview workers (`playground/compose-preview/`, `playground/swiftui-preview/`) consume built Foundation artifacts to render static PNGs over loopback HTTP; they never read sibling source trees or run model generation.

## 6. Cross-module API index

| API ID | Owner | Level | Form | Primary consumers | Core guarantee |
| --- | --- | --- | --- | --- | --- |
| `foundation.generator-contract` | `ui-foundation` | External | Versioned JSON Schema + Python/TS types | `server`, `integrations`, `generation` | `GenerateRequest`, ordered `GenerationEvent`, `AnswerCompileRequest` (text `<= 200 KiB`, body `<= 1 MiB`), cancellation, typed errors |
| `foundation.surface-contract` | `ui-foundation` | External | Versioned JSON Schema, A2UI v1.0 pin, Python/TS/Kotlin/Swift types | All renderers, `generation`, `server` | Canonical `SurfaceArtifact`, `SurfaceUpdate` (`base_revision` -> `revision`), validation, fallback, `local-calculation-v1` |
| `foundation.catalog-contract` | `ui-foundation` | External | `ui-foundation/surface/contracts/catalog/` generated JSON + Python/TS/Kotlin/Swift exports | Renderers, `atlas`, `generation` | Complete public component catalog (69 component definitions, each supported on Web, Compose, and SwiftUI, plus 3 layout containers), runtime icons (2,034 Lucide icons), theme presets |
| `foundation.host-action-contract` | `ui-foundation` | External | Versioned schema + TS/Python/Kotlin/Swift types | Renderers, `integrations`, Hosts | Single `actionHandler` (`canHandle`, async `execute`, optional `canQuery`/`query`) returning 4-state `ActionOutcome` (`succeeded`/`failed`/`cancelled`/`unknown`) |
| `foundation.host-component-contract` | `ui-foundation` | External | `render_target.host_components` (`HostComponentDeclaration`) in the generator contract + Python/TS types | `generation`, Web Hosts | Host-declared `host:<org>.<name>` components with a closed props-schema subset, a subset of the request's allowed actions, and required `fallback_text`; Web registration through `A2uiSurface` `hostComponents`. See [Host components](host-components.md) |
| `foundation.aegis-contract` | `ui-foundation` | External | `AegisArtifact` v1 schema + Python/TS/Kotlin/Swift validators | Web/Android/iOS Aegis hosts, `generation/aegis-check` | Pre-load runtime allowlist, action/intent admission, byte-length/UTF-8/SHA-256 verification without touching `SurfaceArtifact` |
| `foundation.aegis-android` | `ui-foundation` | Module | Optional Android module `sdk-aegis-android` | Android Host | Admission + `AegisView` (`WebView` + `WebMessageListener`) supporting `aegis-quickjs-2d` and `aegis-quickjs-ui` |
| `foundation.aegis-ios` | `ui-foundation` | Module | Optional SwiftPM product `LittlePressAegis` | iOS Host | Admission (iOS 15+) + `AegisSurface` (`WKWebView`, iOS 18+) supporting `aegis-quickjs-2d` and `aegis-quickjs-ui` |
| `foundation.aegis-runtime` | `ui-foundation` | External | `@littlepress/aegis` + `ui-foundation/aegis/spec/runtime/aegis-quickjs-2d/1.0.0/` | Web/Android/iOS Aegis hosts, `playground` | Sandboxed QuickJS Worker with bounded 2D drawing, state snapshots, optional host ticks, and Host actions |
| `foundation.aegis-ui-runtime` | `ui-foundation` | External | `@littlepress/aegis` (`/trial`) + `ui-foundation/aegis/spec/runtime/aegis-quickjs-ui/` (`2.0.0`, `2.1.0`, `2.2.0`, `2.3.0`) | Web/Android/iOS Aegis hosts, `generation/aegis-check` | Declarative React/Preact-to-DOM/SVG/Canvas/3D sandboxed runtime with live `environment` appearance updates and `report`/`content_size` envelopes |
| `foundation.renderer-web` | `ui-foundation` | External | `@littlepress/web` + CSS | Web Hosts, `website`, `playground`, DSH plugin | Full component renderer, `readA2uiSurfaceState`, `createSurfaceStream()`, `LittlePressAppearance`, `locateComponent()` |
| `foundation.relationship-graph-web` | `ui-foundation` | Module | `@littlepress/web/internal/relationship-graph` | `playground` | QuickJS-hosted semantic relationship graph with Host-owned node data |
| `foundation.renderer-compose` | `ui-foundation` | Module | `ui-foundation/android` Kotlin/KMP SDK | Android Host, `playground/compose-preview` | Native Compose renderer covering full component catalog, `LittlePressAppearance`, `LittlePressSurfaceStream`, local calculations, and Host actions |
| `foundation.renderer-swiftui` | `ui-foundation` | Module | `LittlePress` SwiftPM package in `ui-foundation/ios/LittlePressSDK` | iOS Host, `playground/swiftui-preview` | Native SwiftUI renderer (iOS 18+, decoding iOS 15+) covering full component catalog, `LittlePressAppearance`, `LittlePressSurfaceStream`, local calculations, and Host actions |
| `atlas.catalog-provider` | `atlas` | Module | `atlas/retrieval` Python API + generated knowledge JSON | `generation`, `playground` | Authoring guidance, recipes, fallback policies, and data-shape rules keyed by component ID |
| `atlas.context-provider` | `atlas` | Module | `atlas/retrieval` Python API | `generation` | Offline semantic icon retrieval for business context |
| `atlas.lab-data` | `atlas` | Module | `@littlepress/atlas-lab` + `atlas/catalog/server` read-only HTTP | `playground` (`/atlas/`) | Catalog browsing, filtering, grouping, and preview asset serving |
| `generation.surface-generator` | `generation` | Module | Top-level `littlepress_generation` async API | `server` | Widget generation (offline and live), validation, repair, and usage callbacks |
| `generation.report-generator` | `generation` | Module | Top-level `littlepress_generation` (`ReportGenerationRequest`, `ReportDocument`, `ReportGenerator`) | `server` | Flow Report generation, deterministic number/period-comparison checks, streaming events |
| `generation.answer-compiler` | `generation` | Module | Python: `littlepress_generation.compile_answer_artifact`, `authoring_guide`, `authoring_guide_sha256`; Node: `@littlepress/generation-answer`; on device: `LittlePressLocalAnswers` (Swift), `local-answers` (Android) | `server`, `playground/scripts/export-demo-samples.py`, DSH plugin, demo apps | Stateless Markdown and LP-MDX to `SurfaceArtifact` compiler with optional final Widget merge; the LP-MDX authoring guide rendered from the compiler's tag registry |
| `generation.data-update` | `generation` | Module | `littlepress_generation.compile_data_update` | `server` | Validates replacement `data` against compiled widget projection and Atlas `dataShapes` |
| `generation.capabilities` | `generation` | Module | `installed_catalogs`, `installed_themes` | `server` | Read-only catalog and theme metadata without leaking Atlas internals |
| `generation.inference-settings` | `generation` | Module | `InferenceSettings` | `server` | Loads the Chat Completions endpoint, models, and credential |
| `generation.internal-diagnostics` | `generation` | Module | `DiagnosticCheckpoint`, `DiagnosticSink`, `generate_with_diagnostics()` | `server` | Optional per-run stage checkpoints for operator debugging; never exposed on `/v1` |
| `generation.aegis-check` / `generation.aegis-ui-check` | `generation` | Module | `generation/aegis-check` Node package & CLI (`generation/aegis-check/scripts/ui-check.mjs`; `generation/aegis-check/scripts/build-state.mjs` reports whether `dist/` is current); browser build for devices: `LittlePressAegisCheck` (Swift), `aegis-check` (Android) | `generation`, `playground/service` (runs both scripts as Node processes), DSH plugin (bundled), demo apps | Oxc compilation, static allowlist checks, and headless QuickJS trial runs for Aegis programs |
| `cloud.generation-api` | `server` | External | `server/contracts/openapi.json` HTTP/SSE | `integrations`, `playground/service`, partner backends | Bearer-token auth, idempotency, cancellation, gzip SSE, in-memory runs, `/v1/widget-generations`, `/v1/report-generations`, `/v1/answers/compile`, `/v1/answers/authoring-guide`, `/v1/models`, `/v1/catalogs`, `/v1/themes` |
| `cloud.internal-diagnostics` | `server` | Module | Conditional `GET /internal/diagnostics/runs/{run_id}` | `playground` | Read-only run diagnostics behind `LITTLEPRESS_TOKEN`; `404` when disabled |
| `cloud.metrics` | `server` | Module | Conditional `GET /metrics` (Prometheus text format 0.0.4) | Operators' Prometheus | Aggregate run, latency, token, and answer-compile-note series behind `LITTLEPRESS_TOKEN`, enabled by `LITTLEPRESS_METRICS_ENABLED`; labels come from closed sets and never carry user content; `404` when disabled |
| `integrations.cloud-client` | `integrations` | External | Python & TS SDK packages | Partner backends, harness adapters, `playground/service` | Typed HTTP/SSE clients, `HostBridge`, `CloudAnswerCompiler`, `AnswerStream`, LP-MDX prompt helpers |
| `integrations.harness-adapters` | `integrations` | External | Adapter packages & examples | LangChain, Google ADK, DeepSeek Harness (DSH) | Tool-result mapping, LangGraph Report, Widget and Answer nodes, ADK answer streaming, render slot wiring, and Host action callbacks |

## 7. Demo asset boundaries

The Android and iOS demo apps bundle deterministic offline demo assets exported from Playground presets:

- Widget presets (`playground.widget-preset-snapshots`) and Answer/Report demo samples (`playground.answer-samples`, `playground.report-presets`, exported by `playground/scripts/export-demo-samples.py` into `ui-foundation/android/demo-app/src/main/assets/` and `ui-foundation/ios/DemoApp/Resources/`).
- Demo apps read only their bundled assets for offline presets and never import `playground/` source. CI verifies byte-exact sync with `--check`.

## 8. Enforcement

- `python3 scripts/ci/check-repo-boundaries.py` enforces `module-boundaries.toml`, `python_api_top_level_only`, banned private imports, and mobile SDK isolation.
- Isolated packaging checks build wheels and tarballs (`./scripts/release/build-client-artifacts.sh`) and install them in clean environments without workspace path dependencies.
- Workspace preferences in Playground (`playground/web/src/shared/workspacePreferences.ts`) stay local to `playground/` and are shared across `/playground`, `/atlas/`, and `/docs`.
