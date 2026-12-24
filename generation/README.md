# Generation Core

`generation` turns a question, an optional existing answer, and business JSON into validated UI surfaces. It handles model calls, LPML compilation, deterministic validation, and quality checks for three workflows:

- **Chat Widget**: compact interactive cards compiled from `question`, optional `answer`, `data`, and `instructions`.
- **Flow Report**: multi-section reports compiled from `ReportRequest` inputs (`question`, `locale`, optional `answer`, `data`, `instructions`, and `sources`).
- **Answer Surface**: deterministic Markdown-to-surface compilation for full assistant responses, with optional attached widgets.

Business execution, authentication, and authorization remain with the Host application and API server.

## Generation flow

Generation is a typed library. The API and Playground services own HTTP
transport. An external harness sends requests through the service or its SDK.

```text
API server / Playground service
  -> typed workflow input
  -> authoring client + local supporting modules (Atlas catalog, icon matcher)
  -> LPML -> Surface IR
  -> deterministic compiler + validation + QA
  -> SurfaceArtifact / ReportDocument / incremental messages + run trace
```

## Public Python API

Other modules import only from the top-level `littlepress_generation` package. Internal modules are organized by workflow (`widget/`, `report/`, `answer/`) over shared building blocks (`core/`, `lpml/`, `providers/`, `ui-foundation/surface/`, `a2ui/`, `authoring/`, `pricing.py`).

Key top-level entry points:

- `CommercialSurfaceGenerator` and `ReportGenerator`: run live or offline generation, yield Foundation `GenerationEvent` / `ReportGenerationEvent` streams, and report model usage via a separate callback.
- `installed_catalogs()` and `installed_themes()`: return installed renderable catalog and style pack descriptors without calling a model.
- `offline_surface_generator()` and `offline_report_generator()`: run deterministic offline compilation from real inputs.
- `compile_data_update(..., projection_plan=..., surface_messages=...)`: refreshes a Widget from new raw JSON using the server-side `projection_plan` frozen at generation time. Tool arrays are re-indexed by tool name, then revalidated for types, stable IDs, action payloads, and component capacities.
- `compile_answer_artifact()` compiles an `AnswerCompileRequest` into a complete `SurfaceArtifact` without calling a model or holding state. See the [Answer guide](../playground/web/content/docs/en/answer/index.mdx).

### Answer compiler

Public behaviour is in the [Answer guide](../playground/web/content/docs/en/answer/index.mdx#lp-mdx). The compiler itself is the shared Rust core in [`answer-core/`](answer-core/README.md) (design in [docs/architecture/answer-rust-core.md](../docs/architecture/answer-rust-core.md)); `src/littlepress_generation/answer/` is the Python face of it, and `answer/` is the TypeScript face over the same core built to WASM. Each Python module serializes its inputs to JSON, calls the core through `_core.py` (the `littlepress-answer-core` wheel from `answer-core/`) and rebuilds the Python types; host work the core cannot do (child processes, request validation, streaming state) stays here. The corpus in `answer/test/parity/` pins both faces to the same outputs.

What each Python module does:

- `markdown.py`: `compile_markdown` calls the core's Markdown compiler (`answer-core/crates/core/src/markdown.rs`) and rebuilds `Compiled` from its JSON; `format: "markdown"` must stay byte-identical, which `tests/fixtures/answer/markdown-goldens.json` pins.
- `mdx.py`: `compile_lpmdx` serializes the options (actions, `data`, sources, entities, exports) and the host callbacks, calls the core's `compile_lpmdx` and then `append_math_typeset`. `TAG_ATTRS` is read from the core's registry (`tag_attrs_json`), the single list of tags and attributes; an attribute with `drawn=False` is accepted with an `ignored_attribute` note because its component has no property yet.
- `streaming.py`: `compile_partial` and `AnswerStream` recompile the whole text each step through the core and send only changed components and data writes; the stream keeps the timing, the option snapshots and the frame check (`check_messages`).
- `scripts.py` runs the Aegis UI checker (`generation/aegis-check/scripts/ui-check.mjs`, which prints the runtime pin it checked against) in a child process with only `PATH` in its environment, a 20 s timeout and at most 2 checks at once, and caches verdicts (passed, refused, timed out) by the program's SHA-256 in the process. `CheckSession` is handed to the core as a callback (`_core.make_script_callback`); the core asks once per compile whatever the answer and checks the first three blocks side by side, and `extract_script_programs` lists the programs ahead so their verdicts can be fetched before the compile. The checker is found through `LITTLEPRESS_AEGIS_CHECK_DIR`, then this checkout's `generation/aegis-check`, then `/app/generation/aegis-check` (the API image); `LITTLEPRESS_NODE` names Node. `unfenced` removes a ```` ``` ````/```` ```jsx ````/```` ```tsx ```` fence that wraps a whole program.
- `svg.py`: `svg_program` and `svg_fallback` call `answer-core/crates/core/src/svg.rs`, which turns an `svg` into a program that hands its parsed XML to `React.createElement` as a JSON literal, expanding `use` and `symbol`, and rejects script-bearing elements and external style URLs.
- `typeset.py` keeps one Node worker (`generation/typeset/scripts/worker.mjs`, RaTeX via `ratex-wasm`) per process, started on first use, restarted when it exits or misses its 2 s deadline, with an LRU cache by `(tex, display)`. The core's `typeset_formulas` (`answer-core/crates/core/src/mdx/mod.rs`) calls it as a host callback for each `$…$` span, in document order, applies the per-answer limits and writes the glyph dictionary to `/answer/glyphs`. The worker wraps each `\frac` it can identify for certain in braces before layout (`generation/typeset/src/fractions.mjs`), so RaTeX spaces it as KaTeX does; labels keep the TeX as written. Before merging any change to typesetting, run `LITTLEPRESS_MATH_CJK_FONT=<file> node generation/typeset/scripts/gate.mjs`: it compares the 40 formulas in `generation/typeset/gate/formulas.json` with KaTeX 0.19.1 in headless Chromium against the pins in `generation/typeset/gate/baseline.json` and fails on any missing glyph, clipped ink or misplaced script. It needs Chromium and the Noto CJK font, so it is not in CI.
- `download.py` holds what a `<download>` may save, each check in the core: `exported` (a path in the request's `exports` or below one), `table_shape` (a list of flat objects or a 2-D list) and `safe_filename`, which cleans a name exactly as the renderers do (`ui-foundation/surface/contracts/fixtures/renderer/download-export.json`). The renderers write the file; the compiler only checks the Host's `data`.
- `guide.py` returns the model-facing authoring guide (`authoring_guide()`, served as `GET /v1/answers/authoring-guide`), rendered by the core (`answer-core/crates/core/src/guide.rs`) from the same tag registry: every drawn attribute with its tokens (`Attr.values` keep their order; `Attr.ignored` values, `drawn=False` attributes and `Attr.alias` spellings such as `textAlign` for `align` are left out), plus the rules, the script-block section and three examples. `tests/test_answer_guide.py` reads the rendered text back and checks it lists exactly what the compiler accepts and draws, and compiles each example in it with no diagnostics (the program example also through the real checker when `generation/aegis-check` is built). It uses a few thousand tokens, with the exact size varying by compiler version. The test allows up to 12,000 characters; trimming it by enabled tags is not done yet.
- `artifact.py` validates an `AnswerCompileRequest` and builds the `SurfaceArtifact` (`compile_answer_artifact`, with `AnswerRequestRejected` for a request the contract refuses); `compiler.py` joins the compiled answer with widget messages (`compile_answer`, `append_widget`, `fold_messages`); `checks.py` holds `AnswerCompileError`; `host_values.py` and `highlight.py` are the host-side callbacks for Host-provided values and code highlighting.

Where the behaviour lives in the core (`answer-core/crates/core/src/`):

- `mdx/scan.rs` scans tags (`scan`, `parse_tag`) and reads a `script-block` or `svg` as raw text up to its closing tag (`raw_end`: a program up to the first `</script-block>`; an svg as XML, counting nested `svg` elements and skipping comments, CDATA sections, declarations and quoted attribute values; while streaming only this strict reading decides; once the answer is done, an svg whose quotes never balanced is read again in recovery mode, where a quote still open at a `<` is broken, so streaming still ends as one compile does) and, while that tag has not arrived, cuts the answer there (`Scan.raw_unclosed`), so a half-written program is never checked.
- `registry.rs` is the single list of tags, attributes and limits (`MAX_CAROUSEL_ITEMS`, `MAX_SCRIPT_BLOCKS`, ...); `mdx/mod.rs` nests the tags and drives the compile; `mdx/blocks.rs` draws blocks, `mdx/interactive.rs` controls, forms and script blocks, `mdx/icons.rs` the icon set.
- Data paths (`mdx/state.rs`): `declared_paths` reads the paths controls bind from every complete tag in the text and marks the later of two conflicting binds by tag position; `compile_lpmdx` first leaves out every control that falls back on its own, found by running the same compile leniently (every path assumed declared, nothing conflicting), then declares the rest in document order and recompiles from scratch, with each control that fails on a path made text for good, until every reserving control is drawn (`test_random_answers_compile_as_if_their_invalid_controls_were_text` checks 2,000 seeded answers against the same answers with their invalid controls as text). A tag that falls back restores one checkpoint of everything it may have changed (`checkpoint` / `roll_back`: components, ids, paths read, controls drawn, stored image addresses and choices, what it told its form), so the answer goes on exactly as if it had been its text; a checkpoint is O(1) (table lengths and a position in the undo journal, never a copy), which `test_a_checkpoint_copies_nothing_the_answer_already_holds` guards. The stream deletes (`null`) a data path no component reads any more; `read_path` checks each `/data/` path against `data` or those; `data_slice` copies the used top-level keys into the data model. A tag that draws nothing rolls back the paths it read. Written-out options and image addresses go under `/answer/`.
- A fallback (`fallback` in `mdx/state.rs`) removes everything the tag began to draw and every path it read. A diagnostic names the attribute and rule, never a value from the answer or `data`; at most `MAX_DIAGNOSTICS` (32) are kept.
- Carousels (`carousel_block` in `mdx/blocks.rs`) draw `LPPager_Default` with one child per item, up to `MAX_CAROUSEL_ITEMS` (12, as many as `LPTabs_Default` has tabs): a `carousel-item` becomes a vertical `LPStack_Default` of its blocks, a `carousel-media-item` an `LPImage_Default` with `preview` through the same `image` rules; items stay inside their carousel and carousels out of each other. An image's `preview` and its `action` (a Host event checked like a button's) exclude each other, and an image with `action` needs a non-empty `alt` or `caption` to name its button. The shared renderer fixture `ui-foundation/surface/contracts/fixtures/renderer/carousel.json` is this compiler's output for its `answer`, which `test_the_shared_carousel_fixture_is_what_the_compiler_sends_for_its_answer` checks.
- Interaction waits for `done`, enforced by the renderers: while `answerState` is `streaming` they ignore every tap and hold every control and form, so the compiler sends them as written (`disabled` is the author's value or `false`, which the catalog requires on five control types) and a streamed block is already its final shape. `checkbox lineThrough` and `slider marks` are drawn; marks are read from a JSON literal or a `/data/` path once, at compile time, because `LPSlider_Default.marks` is a literal array.
- Script blocks (`mdx/interactive.rs`): the 3-block limit is a counter the undo journal restores, so a block inside a tag that falls back gives its place back; a form is told when a submit button inside it was dropped unclosed; `Compiled.scripts` keeps the compiled bytes of the blocks finally drawn, which `artifact.py` returns as `SurfaceArtifact.scripts`. A block that falls back is exactly its escaped fallback text (`test_a_block_that_falls_back_is_exactly_its_fallback_text`). Blocks are self-contained: the manifest declares no inputs, outputs, actions or effects.

### Projection and Diagnostics Boundaries

- **Projection metadata**: `CommercialSurfaceGenerator` and `offline_surface_generator` accept a `projection_sink` callback receiving `WidgetProjectionMetadata(request_id, run_id, plan)`. This metadata is stored server-side and never included in `GenerationEvent`, `SurfaceArtifact`, or client responses. Only leaf values read by rendered components and actions are projected into runtime data.
- **Interactive calculations**: Fixed calculation functions and boundaries are specified in [Interactive Quote](../ui-foundation/surface/README.md#local-quotation-calculations). Calculation operands and currency must bind to Host data or named calculations; only `divide.right` permits the spec-declared divisors `100` and `10000`. Imported Surface IR checks argument types, depth limit (8), call budget, and constant divide-by-zero before permitting empty editable drafts. Price refresh validates integer bounds and returns `calculation_type` with the data path on overflow. The private refresh plan format is v1.
- **Internal diagnostics**: `generate_with_diagnostics(...)` on `CommercialSurfaceGenerator` and `ReportGenerator` accepts a per-call `DiagnosticSink` recording `DiagnosticCheckpoint` snapshots (raw model text, LPML, deterministic checks, and timings) without exposing them in public events. Plain `generate(...)` skips diagnostic construction and serialization. Sink failures do not affect public results, event ordering, or usage reporting. The read-only `diagnostics_supported` property is `true` only when both sync and streaming factories accept `diagnostic_emit`. See [Internal Diagnostics](../server/README.md#internal-diagnostics).

## Model configuration

Set these values in the repository root's `.env` or the service environment:

| Setting | Value |
| --- | --- |
| `LITTLEPRESS_MODEL_BASE_URL` | Base URL of an OpenAI-compatible API, without `/chat/completions` |
| `LITTLEPRESS_MODEL_API_KEY` | Provider credential. Leave blank for a local endpoint that requires none. |
| `LITTLEPRESS_MODEL` | Model ID accepted by the endpoint |
| `LITTLEPRESS_MODEL_REASONING_EFFORT` | Optional. Sent as `reasoning_effort` when set. |
| `LITTLEPRESS_REPORT_MODEL` | Optional Report model on the same endpoint |
| `LITTLEPRESS_REPORT_REASONING_EFFORT` | Optional Report reasoning effort |

For example, a Gemini model that supports `low` reasoning can use:

```dotenv
LITTLEPRESS_MODEL_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai
LITTLEPRESS_MODEL_API_KEY=<your-provider-key>
LITTLEPRESS_MODEL=gemini-3.6-flash
LITTLEPRESS_MODEL_REASONING_EFFORT=low
```

The service reads process variables before dotenv values and mounted files in
`LITTLEPRESS_SECRETS_DIR`. A mounted credential file is named
`LITTLEPRESS_MODEL_API_KEY`. Report and reasoning options require both the
base URL and the main model ID. For Widget and Report without a provider call,
leave the model settings blank and use `engine=offline`.

| Service | Base URL |
| --- | --- |
| OpenAI | `https://api.openai.com/v1` |
| Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` |
| DeepSeek | `https://api.deepseek.com` |
| Moonshot | `https://api.moonshot.ai/v1` |
| LM Studio | `http://127.0.0.1:1234/v1` |

The OpenAI endpoint uses `max_completion_tokens`; the other endpoints use
`max_tokens`. Reasoning levels depend on the model. Leaving the setting blank
uses the provider's default, which can take much longer to respond. Report
shares the main endpoint and key and uses the main model and reasoning unless
overridden.

In a local Playground started by `./scripts/dev.sh`, Settings configures the
endpoint and `.env` is listed for compatibility; see
[local key management](../server/README.md#local-key-management).
`configured_provider_keys()` and `probe_provider_key()` back that page.

Aegis uses the same model for text and program generation. The optional
`OPENAI_API_KEY`, `GEMINI_API_KEY`, and `DEEPSEEK_API_KEY` enable the respective
voice integrations. DeepSeek voice uses the configured chat model to compose
replies. Gemini also enables web search when selected in Aegis.

## Per-run model selection

The API checks the idempotency key before resolving an optional model or the
product default. A matching retry returns the existing run and preserves its
original model even if the default changes. A new run records the selected
model separately from the request and uses it for generation, retries and
repair. Report raises timeout and output limits for its workload while keeping
the selected model and reasoning settings.

`GET /v1/models` lists configured IDs and product defaults. The unauthenticated
`GET /health` reports `model_count` and `defaults`. Neither route calls a model.
See the [API reference](../playground/web/content/docs/en/reference/api.mdx#models)
for the response and selection errors.

## Development

Keep expected outputs under `tests/fixtures/` fixed when testing the compiler.

Prerequisites: Python 3.13 and `uv`, plus Rust 1.97.1 (via `rustup`, pinned in `answer-core/rust-toolchain.toml`) with the `wasm32-unknown-unknown` target and the `wasm-bindgen` CLI at the version in `answer-core/Cargo.lock` for the Rust answer core. `./scripts/doctor.sh` checks them.

The `littlepress-answer-core` wheel is built from `answer-core/` by `uv sync` with maturin, per machine; it is not published. A `littlepress-generation` wheel installed outside this repository needs the matching `littlepress-answer-core` wheel for its platform and Python version supplied beside it (`scripts/ci/check-package-isolation.sh` passes it with `--with`). On macOS 26 with Xcode 26, run `uv sync` with `CARGO_PROFILE_RELEASE_STRIP=none` (`scripts/bootstrap.sh`, `generation/scripts/check.sh`, `scripts/ci/core.sh` and `scripts/ci/check-package-isolation.sh` set it on macOS): Xcode's `strip` can leave the extension's LINKEDIT string pool misaligned, and dyld then refuses to load it.

Run checks from the `generation/` directory:

```bash
uv sync --frozen
uv run pytest
uv run mypy src tests
uv run ruff check src tests
```

Run the deterministic end-to-end integration check from the repository root with `./scripts/ci/check-m3-integration.sh`. Standard test suites never invoke paid models.

## Benchmarks

`generation` does not expose its own HTTP server. Scripts under `scripts/` run offline verification and explicitly authorized live model benchmarks directly against internal workflows.

### Answer Compiler Benchmark

Offline, no model, no keys. Three workloads: 94 KB of plain Markdown (80 sections), 46 KB of LP-MDX (the three authoring-guide examples 30 times), and the 135-case `compile_answer` parity corpus in `answer/test/parity/`. Both scripts check the corpus against its recorded outputs before timing it and stop on unexpected compilation errors. Both scripts report the best and median of `--rounds` runs and write `--json` for comparison across checkouts.

```bash
uv run --directory generation python scripts/run-answer-benchmark.py --json build/answer-bench.json
corepack pnpm --dir generation/answer run build
node generation/answer/scripts/bench-answer.mjs --json build/answer-bench-ts.json
```

The Python script also times each stage of `compile_answer` (the core call, parsing its JSON, the `compile_partial` face, the catalog validation) and runs `--threads` threads against the same work in sequence; a threaded rate above 1x shows the core releasing the GIL. Measured on 2026-12-03 on an Apple M-series laptop (Python 3.13, Node 24), `main` at `ce979509` (pure-Python and pure-TypeScript compilers) against the Rust core (GIL released, `jsonschema-rs` on the quick validation checks), best of 7:

| Workload | Python `main` | Python Rust core | TypeScript `main` | TypeScript Rust core |
| --- | --- | --- | --- | --- |
| Markdown 94 KB, `compile_answer` | 317 ms | 17 ms | 13.2 ms | 18.0 ms |
| Markdown 94 KB, compile only | 69 ms | 11 ms | 8.1 ms | 14.3 ms |
| LP-MDX 46 KB, `compile_answer` | 91 ms | 6.4 ms | 31.8 ms | 20.7 ms |
| LP-MDX 46 KB, compile only | 26 ms | 5.9 ms | 15.6 ms | 7.8 ms |
| Parity corpus, 135 answers | 30 ms | 32 ms | 54 ms | 56 ms |
| 8 threads vs sequential, Markdown | 0.97x | 1.74x | | |
| 8 threads vs sequential, LP-MDX | 0.97x | 1.78x | | |

What the numbers say: the Python face is 14-19x faster on large documents, and most of that is the catalog validation (233 ms to 5 ms on the Markdown document), with the compile itself 6x faster. The TypeScript face is 1.5-2x faster on LP-MDX, where the Rust scanner replaces the slow part, and about 1.4x **slower** on plain Markdown, where V8's JIT on `markdown-it` beats the WebAssembly build plus the JSON crossing (the WebAssembly call alone takes longer than the whole pure-TypeScript compile). Short answers (the parity corpus averages 190 bytes) are dominated by fixed per-call cost on both sides and gain nothing.

### Widget Benchmark

Run offline without reading `.env`:

```bash
uv run --directory generation python scripts/run-widget-benchmark.py \
  --providers deterministic \
  --scenario flight-status \
  --workers 1 \
  --output-dir /absolute/new/path/to/results
```

Omitting `--scenario` runs the fixed 20-scenario set; `--all` runs all scenarios. The script saves artifacts, latencies, and token usage per provider and supports `--resume-successes`. Live providers read normal model settings, incur cost, and keep failures as failure records without falling back to offline output.

### Report Benchmark

`scripts/run-report-benchmark.py` and `scripts/report_benchmark.py` invoke the private Report workflow, pricing table, and provider clients. Run offline with:

```bash
uv run --directory generation python scripts/run-report-benchmark.py \
  --provider deterministic \
  --all \
  --sample
```

Live runs require explicit authorization and `--yes-spend`. A cross-run ledger enforces `--max-calls` and `--max-usd` before each call. Default output goes to `build/report-benchmark/`.

### Aegis UI Benchmark

`scripts/run-aegis-benchmark.py` and `scripts/aegis_benchmark.py` evaluate real models writing `aegis-quickjs-ui` programs against the 26 scenarios in [`scripts/aegis-scenarios.json`](scripts/aegis-scenarios.json).

Each run follows four steps:
1. The model writes a program using the authoring guide (`generation/aegis-check/src/aegis-ui/authoring-guide.md`).
2. `generation/aegis-check/scripts/ui-check.mjs` compiles the program and trial-runs it in QuickJS, emitting JSON with `status` matching its exit code (`0` `ok`, `1` `invalid`, `2` `incomplete`). A passing program with a `Scene3D` is run a third time with its scene recorded for 240 frames of 50 ms, and `generation/aegis-check/src/aegis-ui/scene-report.ts` (`sceneReport`) returns warnings with `phase: "scene"`: `SCENE_FRAMING` (the content fills under 35% of the starting view, more than 10% of it is outside, or the camera does not look at its centre; with a suggested camera), `SCENE_PASS_THROUGH` (a moving shape enters a still one that is not a wireframe or under 0.3 `opacity`) and `SCENE_LABELS` (`Label3D` names smaller than 13; names that overlap on screen are only counted in `metrics.labelOverlaps`, because the `2.3.0` scene keeps them apart). The warnings do not change `status`; the Playground's Aegis Live sends them to its one polish rewrite. With Node 24 on an Apple-silicon Mac, the three trials together took 0.7 to 2.1 s for five generated 3D programs. Checker crashes without a JSON result are recorded as `error` in `*.check.json` and do not trigger model repair.
3. Programs marked `invalid` receive one repair pass with checker diagnostics.
4. The first repeat of each scenario runs an additional single-change edit round.

#### Scene scripts

`ui-check.mjs --scene-scripts` (`checkUiProgram({ sceneScripts: true })`) accepts `<ThreeScene>`, whose `draw` function draws with three.js. Use it only for a Host that mounts programs with [`sceneScripts: true`](../ui-foundation/aegis/runtime/README.md#scene-scripts); without it such a program is `invalid`. A result with `"sceneScripts": true` has such a scene.

The trial run never runs `draw`. Because its text moves to a Worker, the checker resolves its names from the source (`generation/aegis-check/src/aegis-ui/scene-script.ts`) and reports `SCENE_SCRIPT_NAMES` for constants and helpers declared outside it, page names (`useState`, `lp`, components), JSX, and names that do not exist there. Other mistakes in `draw`, such as a method that does not exist, show only in a browser. A `draw` that cannot be told from the text (a prop of a wrapper component, a lookup) is not checked.

To ask a model for such programs, put [`three-scene-guide.md`](aegis-check/src/aegis-ui/three-scene-guide.md) in place of the authoring guide's `## 3D` section, as `authoringGuide(true)` in `generation/aegis-check/scripts/guide.mjs` does.

#### Programs written into a conversation

`generation/aegis-check/src/aegis-ui/live-writer.ts` (`@littlepress/generation-aegis-check/live`) is the loop of Aegis Live: ask a model for a program, check it, have it repaired once, hand it over. It calls no model. `startLive(request, host)` and `advanceLive(state, answer, host)` return the next step:

| `kind` | What it holds |
| --- | --- |
| `model` | `system`, `prompt` and `maxTokens` of the next call, and the `state` to pass back with the model's answer |
| `ready` | `program`: `title`, `usage`, `changes`, `inputs`, `hostMeta`, `spec`, `source`, `compiled`, `runtimeVersion`, `sceneScripts` |
| `failed` | `reason`, and `about`: `answer`, `program` or `checker` |

`percentProblems` compares the page's text after the trial's first frames (`smoke.text` of the check) with the inputs: an input of 10 or more that is a percentage (its `max` is 100, or its name or description says so) must not be shown as a hundred times its value, such as `4500%` for 45. It does not see text drawn on a canvas, other wrong numbers, or a percentage that goes wrong only after a control is moved. A rewrite that cannot be read or does not pass the check is dropped, and the program before it is handed over.

`state` is plain JSON, so the caller can keep it while the model writes and run each step in a new process or a reloaded web view. `request.policy` sets how much is asked of a program:

| | `service` | `device` |
| --- | --- | --- |
| A change to the program on screen (`base`) | SEARCH/REPLACE edits; the whole program when they do not fit | The whole program |
| A program without inputs | Asked for once more | Accepted |
| A program that passes but breaks the screen's rules (`lintSource`, unsupported tags) | Rewritten once | Accepted |
| A program that passes but starts with a percentage a hundred times too large (`percentProblems`) | Rewritten once | Rewritten once, unless it was already repaired |
| Problems sent for the repair | The first 12 diagnostics | The first 5 errors |

`generation/aegis-check/scripts/live-step.mjs` runs one step as a process: JSON on stdin (`{"request": ...}`, then `{"state": ..., "answer": "..."}`), one JSON object a line on stdout, the last with `"type": "next"`. In a web view, `littlepressAegisLiveStep(input)` of the browser bundle takes the same input. `generation/aegis-check/test/fixtures/live-writer-service.json` holds 28 conversations with every prompt and check they lead to; a change to a prompt changes the file.

`AegisProgramWriter` (`generation/src/littlepress_generation/aegis/program_writer.py`) runs the `service` policy with the configured endpoint: each step is a `live-step.mjs` process with only `PATH` in its environment and 60 s, and each prompt goes out through `providers/chat_completions.py` with `maxTokens` (32,000, thinking included) and a 90 s timeout; an answer cut off at that limit fails with that reason instead of being checked. In a checkout it asks `generation/aegis-check/scripts/build-state.mjs` (`--probe`) whether the checker is built before it pays for a model call. The server offers it as [`POST /internal/aegis-programs`](../server/README.md#aegis-programs).

Calls stream to capture time-to-first-token, growth curves, token counts, and cost, while scanning for disallowed idioms (`import three`, network calls, `eval`, URLs).

Build the checker before running:

```bash
cd generation/aegis-check && corepack pnpm install --frozen-lockfile && corepack pnpm run build
```

`corepack pnpm run build:browser -- <dir>` bundles the same UI checker for a web view (`generation/aegis-check/src/aegis-ui/browser.ts`, oxc over its `wasm32-wasip1` builds, `node:fs` and `node:perf_hooks` stubbed). It writes `check.js`, the two oxc `.wasm` files, `index.html`, the `aegis-quickjs-ui` runtime manifests it pins to, and `guide/` with `authoring-guide.md`, `scene-authoring-guide.md` (the same guide with `three-scene-guide.md` in place of its 3D section) and `live-program-rules.md` (how a program is asked for in a conversation: a ```json description of title, usage and inputs, and a ```jsx program reading them with `useHostState()`; `AegisProgramWriter` reads the same file), and `live-scene-rule.md` (said with a request while three.js is on: when 3D is wanted). `littlepressAegisCheck(source, { state, sceneScripts })` runs the trial from the program's starting values, accepts a `<ThreeScene>` only with `sceneScripts: true`, and returns up to five `problems` for an invalid program; `littlepressAegisLiveStep(input)` is one step of [writing a program into a conversation](#programs-written-into-a-conversation); the iOS `LittlePressAegisCheck` package runs it on the device (see [answer-core](answer-core/README.md#on-device-answers-on-ios)).

Every invocation (including `--dry-run` and `--recheck`) runs a fixed smoke program through the checker first and exits immediately if the checker does not return a verdict.

Run offline with a canned program:

```bash
uv run --directory generation python scripts/run-aegis-benchmark.py --dry-run --scenario projectile
```

Live runs default to `gemini:gemini-3.8-flash` (`low` reasoning) and `deepseek:deepseek-flash` (thinking disabled). Paid runs require `--yes-spend`, refuse to run if the authoring guide is missing unless `--allow-placeholder-guide` is passed, and reserve worst-case cost per concurrent call against `build/aegis-benchmark/ledger.json` (`--max-calls`, `--max-usd`, default `$10`).

Results are written to `build/aegis-benchmark/<run-id>/`:
- `plan.json`: model settings, authoring guide SHA-256, checker command, and code version.
- `scenarios.json`: scenario definitions used and file SHA-256.
- `outcomes.json`, `summary.json`, `summary.md`: per-run records and summary tables.
- `<model>/<scenario>/r<N>/`: prompt, raw output, extracted program, check result, and compiled output.

Interrupting a run (Ctrl-C) or hitting a worker error stops scheduling new calls, waits for in-flight calls to finish, and writes partial `outcomes.json` and summaries marked `incomplete`. If budget refuses a repair, the paid first attempt is kept under `repair_refused`. Use `--recheck <run-id>` to re-evaluate saved programs with the current checker into `outcomes-recheck.json` and `summary-recheck.md` without calling models.

#### Browser Verification

Programs that pass the checker can be mounted in a browser via `ui-foundation/aegis/runtime/scripts/benchmark-browser.mjs` (sandboxed iframe to QuickJS), capturing before/after screenshots and a review gallery from the run directory alone:

```bash
cd ui-foundation/aegis/runtime
node scripts/benchmark-browser.mjs --run ../../build/aegis-benchmark/<run-id>
```

Options:
- `--tag recheck`: read `outcomes-recheck.json` and write `site-recheck/`, `review-recheck/`, and `browser-recheck.json`.
- `--resume`: keep entries with `completed: true` and re-run timed-out or `harness_error` entries.
- `--cdp <url>`: connect to an existing browser and open background tabs without closing it.
- `--scenarios <file>`: supply a scenario file for older runs lacking `scenarios.json`.

An automated `interaction yes` flag indicates only that content changed or a new report arrived after the probe action; human reviewers still verify scenario requirements in the gallery.

## Report authoring

The Report compiler binds chart, metric, and table values to the source data.
It can compare two periods or align 2–10 named series by a unique integer or
string key. It keeps first-source order and then appends new keys in source
order. A missing match omits the corresponding calculation. Arithmetic
records the input locations. The model writes narrative and chooses the
locations, so those guarantees apply to projected values and calculations.
Use [Report materials](../playground/web/content/docs/en/report/input.mdx)
and the [API reference](../playground/web/content/docs/en/reference/api.mdx#report-api)
to shape the request.

## Aegis program checker

Build and test the checker from the repository root:

```bash
./generation/aegis-check/scripts/build.sh
corepack pnpm --dir generation/aegis-check run test
```

The UI checker validates single-file JSX, compiles it with Oxc, and runs
ordinary and large-text QuickJS trials without invoking a real Host. Only
`ok` supplies a deliverable compiled program. Trials check startup and
bounded execution. A browser or device test is still needed for layout and
interaction. Refresh the runtime-owned parts of the
[authoring guide](../generation/aegis-check/src/aegis-ui/authoring-guide.md) with
`node generation/aegis-check/scripts/ui-guide.mjs` after changing the catalog.

The 2D checker uses a child process for source, contract, and compile-only
checks. This bounds parser and engine failures for untrusted programs. Use
the `AegisChecker` API or its CLI, close the checker when finished, and treat
an `unchecked` result as incomplete. An `ok` result does not run program
callbacks. See the [runtime package](../ui-foundation/aegis/runtime/README.md) for browser
tests and the [Surface pipeline](../docs/architecture/surface-pipeline.md#2d-frames)
for the execution limits.

Checker tests use a manual deadline clock so a slow runner cannot change a
verdict. Timeout tests advance that clock. The shipped checker uses real time
and accepts deadlines from 1 to 10,000 ms.
