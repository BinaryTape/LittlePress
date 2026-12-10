# LittlePress Contributor Guide

This guide is for human contributors and coding agents (Codex, Claude Code, Gemini CLI, and similar tools). See [README.md](README.md) for product overview and setup, and each module's `README.md` for module-specific details.

## Repository structure

Each top-level directory belongs to a module. Module IDs, owners, and allowed cross-module dependencies are defined in [`docs/architecture/module-boundaries.toml`](docs/architecture/module-boundaries.toml) and explained in [docs/architecture/overview.md](docs/architecture/overview.md).

| Directory | Module | Scope |
| --- | --- | --- |
| `ui-foundation/` | `ui-foundation` | Surface contracts, component catalog, Web renderer, Android and iOS SDKs and demos, and Aegis runtime and specs |
| `atlas/` | `atlas` | Component authoring guidance, styles, preview assets, icon retrieval, and Atlas Lab data |
| `generation/` | `generation` | Model providers, LPML authoring and compilation, deterministic validation, repair, prompts, and the Aegis checker |
| `integrations/` | `integrations` | TypeScript and Python SDKs, HostBridge, harness adapters (LangChain, Google ADK, DSH), and examples |
| `server/` | `server` | Generation HTTP/SSE API, OpenAPI contract, and self-hosted delivery bundle |
| `playground/` | `playground` | Local Playground web app and service, Compose and SwiftUI preview workers, and `/docs` |
| `website/` | `website` | Static project website |
| `scripts/` | repo-level | Dev launcher, verification gates, packaging, and boundary checks |
| `docs/` | repo-level | Cross-module [architecture](docs/architecture/overview.md), [visual contract](docs/architecture/renderer-visual-contract.md), and [brand assets](docs/brand/README.md) |

Before changing code, identify which module owns the behavior. For cross-module or public API changes, read the relevant architecture docs first. When ownership, dependencies, or public APIs change, update the boundary registry before updating consumers.

## Development environment

- Toolchain pins: Node 24 (`mise.toml`), invoked with `corepack pnpm`; `uv` `0.10.10`; Python 3.13 (`.python-version`); Rust 1.97.1 with the `wasm32-unknown-unknown` target (`generation/answer-core/rust-toolchain.toml`) and the `wasm-bindgen` CLI at the version in `generation/answer-core/Cargo.lock`.
- Run `./scripts/doctor.sh` to check the toolchain, `./scripts/bootstrap.sh` to install dependencies, and `./scripts/dev.sh` to start the local Playground. Details are in [scripts/README.md](scripts/README.md).
- Always run Python through `uv run --directory <module-dir> ...`. Do not use system Python, `pip`, or manual virtualenvs. `--project` does not change the working directory and is not a substitute for `--directory`.
- Each TypeScript module uses its own pnpm workspace, and each Python module uses its own `pyproject.toml` and `uv.lock`. Keep dependencies, config, and caches scoped to their owning module; never read private files from sibling modules.
- Copy `.env.example` to `.env` for local provider keys. Never print or commit `.env`, API keys, model caches, or private data. Put temporary scratch files in `tmp/` and local build artifacts in `build/`; both are git-ignored.

## Verification

Pick checks proportional to your change using [scripts/README.md](scripts/README.md). Common commands from the repository root:

```bash
python3 scripts/ci/check-repo-boundaries.py      # module boundaries and dependency rules
python3 scripts/ci/check-doc-paths.py            # repository links and source paths in Markdown/MDX
./<module>/scripts/check.sh                   # full check for one module (e.g. ./generation/scripts/check.sh)
uv run --directory generation pytest tests/<test_file>.py
./scripts/ci/check.sh                       # full gate: modules, boundaries, packaging, integration, and mobile
```

- Standard unit tests, deterministic integration tests, and `./scripts/ci/check.sh` never call paid models and require no API keys. Live model benchmarks (flags like `--yes-spend`) are manual opt-in runs.
- For visible UI or layout changes, verify the affected flow through the normal user entry point and capture screenshots in addition to running automated tests. Deterministic tests do not prove live model quality or real-device behavior.
- See the [accessibility skill](.agents/skills/littlepress-accessibility/SKILL.md) for renderer requirements and the scope for Playground interfaces.

## Engineering conventions

- Every schema, catalog, prompt, template, and config file has a single owner. Consume sibling modules only through registered APIs, versioned artifacts, or generated outputs. Never deep-import private files or create ownerless `shared/` folders.
- Regenerate derived artifacts from their owner source and commit them together; never hand-edit generated copies. Schema changes must update fixtures, compilers, validators, renderers, and docs together.
- Treat all model output as untrusted input. Parse into typed structures, compile deterministically, and validate against the pinned catalog before handing messages to a renderer. See [Surface Pipeline](docs/architecture/surface-pipeline.md).
- Standard UI surfaces only reference registered components, typed bindings, and Host-declared actions. They never ship arbitrary scripts, raw SVG paths, or executable expressions. The Host authorizes, validates, and executes all business actions.
- Implement and verify new cross-platform features on Web first, then bring Compose and SwiftUI to parity. Keep existing native consumers contract-compatible and never document planned work as shipped.
- Introduce abstractions only for current needs. Before adding a shared package, module dependency, CI gate, or large fixture batch, verify that the requirement actually needs it.
- Keep tests beside source in each ecosystem's standard layout: Python `src/` + `tests/`, TypeScript/JavaScript `src/` + `test/`, Kotlin `src/test`, Swift `Tests/`.
- Follow the [contribution language guidelines](CONTRIBUTING.md). Use English for identifiers, docstrings, and commit messages.

## Licensing

- All first-party code is licensed under [Apache-2.0](LICENSE). Third-party materials keep their own licenses, tracked in [NOTICE](NOTICE). Update `NOTICE` whenever adding third-party code or assets.
- Standalone distributable packages each include `LICENSE` and their own `NOTICE`.
- Do not publish packages to npm or PyPI, create GitHub releases, or remove `private: true` from package manifests unless explicitly planned.

## Documentation

- Use English for shared engineering documentation. Write localized documentation and examples in the language they serve.
- Update affected docs in the same PR as behavior changes. Keep product goals in root `README.md`, cross-module design in `docs/architecture/` and visual identity in `docs/brand/`, and module details in each module's `README.md`.
- Write directly in present tense about how the current code behaves. Lead with what a developer needs to do, how it works, and what its real limits are. Back claims with verifiable specifics (commands, file paths, fields, numbers, or versions).
- Put code, field names, commands, and API identifiers in backticks. Verify all links and repository paths with `python3 scripts/ci/check-doc-paths.py`.
- Keep UI copy minimal: include only text that helps the user understand content or complete an action.

## Commits and pull requests

- Keep each commit focused on one reason, bundling the corresponding source, generated artifacts, tests, and doc updates.
- Include three sections in every PR description:
  - **Summary**: what problem is solved and what changed; include before/after screenshots for UI changes.
  - **Evidence**: exact commands run, their outcomes, and anything not verified.
  - **Risk**: who is affected, rollback notes, and known limitations.
- When addressing review feedback: reproduce the issue first, fix it at the owning layer without dropping needed behavior, re-verify the reproduction, and add a regression test.
- When reviewing: state how to reproduce each finding, its impact, and its severity.
