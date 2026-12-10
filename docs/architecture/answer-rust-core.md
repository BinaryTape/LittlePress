# LP-MDX Answer Compiler Rust Core Architecture

## 1. Problem and Solution

LittlePress previously maintained two independent implementations of the deterministic Answer compiler (`format: "markdown"` and `format: "lp-mdx"`):

- **Python implementation**: `generation/src/littlepress_generation/answer/` (~6,745 LOC), executed by `server/api` (`/v1/answers/compile`, `/v1/answers/authoring-guide`) and `playground/scripts/export-demo-samples.py`.
- **TypeScript port**: `generation/answer/src/` (~7,514 LOC) plus local `markdown-it` patches, executed in-process by the DSH plugin (`@littlepress/dsh`, see [dsh-model-mode.md](dsh-model-mode.md)).

Both implementations are now consolidated into a single Rust core crate owned by `generation` (`generation/answer-core/`), compiled to:

1. **Python native extension** (`PyO3` + `maturin`) consumed internally by `littlepress_generation.answer`, preserving the existing top-level Python API (`compile_answer_artifact`, `authoring_guide`, `authoring_guide_sha256`, `AnswerRequestRejected`).
2. **WebAssembly package** (`wasm-bindgen --target web`, `wasm32-unknown-unknown`) consumed by `@littlepress/generation-answer` (`generation/answer/`) and bundled into `@littlepress/dsh` (`assets/answer-core/littlepress_answer_wasm_bg.wasm`) with zero platform-specific `.node` binaries—matching how the DSH plugin already bundles WASI `oxc` and `ratex-wasm`.

## 2. Module Ownership and Boundaries

`generation/answer-core/` belongs exclusively to the `generation` module in [module-boundaries.toml](module-boundaries.toml):

- **Public Python boundary unchanged**: `server/api` and `playground/scripts/export-demo-samples.py` continue importing only from top-level `littlepress_generation` (`python_api_top_level_only = true`).
- **Public TypeScript boundary unchanged**: `integrations/typescript/plugins/dsh` continues importing only `@littlepress/generation-answer` (`generation/answer/`). Internally, `generation/answer/` is a thin TypeScript facade over the generated `littlepress-answer-wasm` artifact plus host adapters (`MathTypesetter`, `AegisScriptChecker`, `highlight.js`, and `@littlepress/contracts` Ajv validation).
- **No new cross-module edges**: `ui-foundation`, `atlas`, `server`, `playground`, and `website` gain zero direct Rust dependencies.

## 3. Workspace Layout

```text
generation/answer-core/
├── Cargo.toml                     # Cargo workspace (edition 2024, resolver = 2)
├── Cargo.lock                     # Pinned Rust dependency graph
├── crates/
│   ├── core/                      # Pure Rust compiler kernel (zero Python/WASM/FFI deps)
│   │   ├── Cargo.toml
│   │   ├── src/
│   │   │   ├── lib.rs             # Public Rust API, traits, CompileOptions, CompileResult
│   │   │   ├── json_pointer.rs    # RFC 6901 pointer resolution, setting, and data slicing
│   │   │   ├── host_values.rs     # URL/image/display/NFC/stable_id validation
│   │   │   ├── download.rs        # Export boundary & safe filename sanitization
│   │   │   ├── svg.rs             # XML SVG parsing & Aegis React program generation
│   │   │   ├── registry.rs        # Single-source TAG_ATTRS registry & schema export
│   │   │   ├── guide.rs           # Authoring guide & SHA-256 rendered from TAG_ATTRS
│   │   │   ├── markdown_parser.rs # markdown-it 0.6.1 + CommonMark/CJK emphasis + dollarmath rules
│   │   │   ├── lpmdx_blocks.rs    # Blockquote and list rules with nesting limit, LP-MDX indent rules, markdown-it-py table rule
│   │   │   ├── markdown.rs        # format: "markdown" compiler & inline span extraction
│   │   │   ├── mdx/               # Tag scanner, AST, O(1) rollback journal, blocks, interactive
│   │   │   ├── streaming.rs       # Open-tail mark holding & incremental diff emission
│   │   │   └── compiler.rs        # Artifact assembly & widget data-pointer merging
│   │   └── tests/
│   │       ├── conformance.rs     # Rust conformance suite (icons, CJK, goldens, LP-MDX parity)
│   │       └── hardening.rs       # Untrusted-input cases on a 1 MiB stack (nesting, SVG, slicing)
│   ├── py/                        # Thin PyO3 cdylib (`_littlepress_answer_core`)
│   │   ├── Cargo.toml
│   │   └── src/lib.rs             # JSON boundary + Python host callback bridges
│   └── wasm/                      # Thin wasm-bindgen cdylib (`littlepress_answer_wasm`)
│       ├── Cargo.toml
│       └── src/lib.rs             # JS/TS exports + JS host callback bridges
└── scripts/
    ├── build-wasm.sh              # Builds release WASM + ESM glue into generation/answer/wasm/
    └── verify-core.sh              # Cross-runtime Rust / Python / Node round-trip verification
```

### Why a 3-crate split?

- `littlepress-answer-core` compiles and runs unit and conformance tests directly via `cargo test` in under a second with no Python or Node harness required.
- `littlepress-answer-py` and `littlepress-answer-wasm` contain only thin JSON/callback marshaling glue, preventing platform divergence.

## 4. Boundary Between Rust Core and Host Callbacks

External runtimes remain behind explicit callback hooks so `littlepress-answer-core` stays pure, synchronous, deterministic, and WASM-safe:

| Subsystem | Owner | Rationale |
| --- | --- | --- |
| Tag scanner, AST, `TAG_ATTRS`, validation, `O(1)` rollback journal, data pointer slicing, download/SVG/host-value rules | **Rust core** | Eliminates the primary source of Python/TS drift in one deterministic implementation. |
| Authoring guide (`authoring_guide`, `authoring_guide_sha256`) | **Rust core** | Derived directly from the Rust `TAG_ATTRS` registry so guide and compiler cannot diverge. |
| Streaming open-tail mark holding & incremental diff (`AnswerStream` / `compile_partial`) | **Rust core** | Single streaming state machine across Python and TypeScript. |
| Markdown parsing (`format: "markdown"` and Markdown inside LP-MDX) | **Rust core** | Built on Rust `markdown-it 0.6.1` with CommonMark 0.31.2 delimiter flanking (Unicode punctuation and symbols, so `**Note:**✅` is bold), explicit CJK punctuation boundaries, a block nesting limit, and dollarmath plugins; drops `markdown-it-py`, `mdit-py-plugins`, JS `markdown-it`, `markdown-it-dollarmath`, and `entities`. |
| Formula typesetting (`typeset.py` / `typeset.ts`) | **Host adapter** | Runs `ratex-wasm` (`generation/typeset/`) via deferred typesetting (`defer_typeset: true`) so both sync Python and async Node workers apply identical per-answer budgets. |
| Aegis script block checking (`scripts.py` / `scripts.ts`) | **Host callback** | Runs `oxc` + QuickJS trials (`generation/aegis-check/`). Rust extracts raw `<script-block>` / `<svg>` payloads (`extract_script_programs`), enforces the 3-block journaled budget, and consumes host verdicts. |
| Code syntax highlighting (`highlight.py` / `highlight.ts`) | **Host callback** | Python uses `Pygments`; TypeScript uses `highlight.js`. |
| Catalog JSON Schema check on attached `widget` (`artifact.py` / `artifact.ts`) | **Host callback** | Reuses `@littlepress/contracts` (Ajv) and `littlepress-contracts` (`jsonschema`). |

### Data Crossing Strategy (PyO3 & WASM)

- **JSON boundary**: Structured request/response payloads cross FFI as UTF-8 JSON strings with `serde_json`'s `preserve_order` and `arbitrary_precision` features enabled to preserve deterministic key ordering and large integer parsing (`10**401`). Non-finite floats (`NaN`, `Infinity`) are tagged by the thin Python/TS wrappers before JSON serialization so validators reject them identically.
- **GIL**: `littlepress-answer-py` releases the GIL for the whole of every compile entry point (`guarded` wraps the core call in `allow_threads`) and takes it back only inside a host callback, for that callback's duration. The callbacks are held as `Py<PyAny>` handles, and the first exception one raises is parked behind a `Mutex` and re-raised after the core returns. Several compiles therefore run in parallel across Python threads, and a Python thread keeps running while another compiles; `generation/tests/test_answer_core_gil.py` checks both. The raw `AnswerStream` binding keeps its state behind a `Mutex` that is only locked with the GIL released (`feed`, `finish` and `scripts_base64`), so a second thread waits for the stream without blocking the first one's callbacks; a callback that calls back into the stream that is calling it gets a `RuntimeError` instead of waiting on its own lock.
- **WASM build profile**: `build-wasm.sh` builds with `[profile.wasm]` (`inherits = "release"`, `panic = "abort"`, `lto = "fat"`), which is 7% smaller than the release profile with the parity suite running at the same speed. The profile is for the module only: `littlepress-answer-py` stays on `release`, because it relies on unwinding to turn a panic into a Python exception.
- **Synchronous WASM init**: `build-wasm.sh` emits pure ESM (`wasm-bindgen --target web`) into the ignored `wasm` build directory inside `generation/answer/`. The `@littlepress/generation-answer` loader (`_core.ts`) loads `littlepress_answer_wasm_bg.wasm` synchronously with `initSync`, checking `LITTLEPRESS_ANSWER_WASM_PATH`, the local generated `wasm` directory, and the DSH bundle's `assets/answer-core` directory. The loader is Node-only: it reads the file with `node:fs` and there is no browser build, because the only consumer of `@littlepress/generation-answer` is the DSH plugin, a Node host.
- **No fallback compiler**: the earlier pure-Python and pure-TypeScript compilers are gone. A missing or ABI-mismatched extension fails `import littlepress_generation.answer` at import time, and a missing WASM file fails the first `@littlepress/generation-answer` call with `AnswerCoreError`; neither falls back to a slower path, so a broken artifact is loud rather than silently different.

### Untrusted Input Limits and Failure Modes

Model output is untrusted, so the core bounds every recursive walk and never relies on a panic being recoverable:

- **Markdown block nesting**: blockquotes count one level and list items two (the list and the item), as in markdown-it-py. At `MAX_BLOCK_NESTING` (20, the `maxNesting` of markdown-it's `commonmark` preset that the Python and TypeScript compilers use) block parsing stops and drops the rest of that container, so `"> " * 16000` compiles in linear time to an empty result instead of a 16,000-deep tree that overflows the stack.
- **LP-MDX nesting**: `build_tree` (`crates/core/src/mdx/scan.rs`) keeps at most `MAX_NESTING_DEPTH` (64) open elements. An open tag past that depth is dropped with an `unclosed_tag` diagnostic at its own line and column, its content stays in the enclosing element, and the close tags left over at the end are reported as `stray_close_tag`. The compiler, the AST `Drop`, and the fallback paths are recursive, and about 1,000 nested tags overflow the 1 MiB default WASM stack without this bound. This is a deliberate difference from the pure Python and TypeScript compilers, which have no such limit (pure Python raises `RecursionError` near 190 levels): past 64 levels the Rust core's components and diagnostics differ from theirs. `tags_past_the_nesting_limit_are_dropped_at_their_own_lines` in `crates/core/tests/hardening.rs` pins the behaviour at 66 levels.
- **Emphasis depth**: emphasis, strong and strikethrough have no depth limit, and output matches the pure Python compiler at any depth. markdown-it-py keeps them as a flat token list, while the Rust `markdown-it` crate nests a node per pair, so `"*a " * n + "x" + " a*" * n` builds a tree `n` levels deep. Every walk over the parsed inline tree therefore keeps its own heap stack: the span builder (`SpanEmitter::visit` in `crates/core/src/markdown.rs`), and `walk_mut`, `text_special_to_text` and `softbreaks_to_hardbreaks` in `crates/core/src/markdown_parser.rs`, which replace the crate's `Node::walk_mut` (it grows the stack with `stacker`, which cannot grow it on WASM). The crate's `Drop for Node` recurses too, so every parse goes through `ParsedTree`, which drains the tree bottom-up before it drops. Open marks are counted per kind (`MarkSet`), and a spent closer stops scanning for openers, so compiling stays linear in depth. `deeply_nested_emphasis_compiles_on_a_wasm_sized_stack` in `crates/core/tests/hardening.rs` covers 2,000 and 20,000 levels on a 1 MiB stack, and `generation/answer/test/wasm-deep-emphasis.test.mjs` (run by `verify-mvp.sh` against its Node WASM build, skipped without one) covers them in the WASM build and checks that a later compile in the same module still works.
- **SVG**: `svg_program` and `svg_fallback` walk the XML tree iteratively, cap element depth at `MAX_DEPTH` (64), drop `script`, `style`, `foreignObject`, `iframe`, `embed`, `object`, `handler`, `link`, `meta`, `base`, `audio`, `video` and the animation elements (`animate`, `set`, `animateTransform`, `animateMotion`, `animateColor`, `discard`) together with their subtrees and keep the rest of the drawing. Nothing inside a dropped element, or inside an element from another namespace, is reachable through a `use` id or chosen as the fallback `title`, including when `svg_fallback` reads unparsable markup loosely. They strip `on*` and `href` attributes, and drop each `style` declaration and each `fill`, `stroke`, `filter`, `mask`, `clip-path`, `marker`, `marker-start`, `marker-mid`, `marker-end` or `cursor` attribute whose value contains `url(...)` to anything but a `#fragment`, `image-set(...)`, `image(...)`, `element(...)`, `expression(...)`, `javascript:`, a backslash or `/*`. Local references such as `fill="url(#grad)"` are kept.
- **Host callback exceptions**: a Python exception or JS throw inside a highlight, typeset, script-check or payload-validation callback is parked by the binding crate and re-raised to the caller after the core call returns; the core itself only sees "no result".
- **Panics**: `littlepress-answer-py` catches panics from compile entry points and raises `RuntimeError("answer core panicked: ...")`, an ordinary `Exception` that API error middleware handles as a 500. On `wasm32-unknown-unknown` a panic traps and the instance cannot be re-initialised, so the `@littlepress/generation-answer` loader (`_core.ts`) records the panic message from the `takeLastPanic` export, throws `AnswerCoreError`, and fails every later call fast instead of running on a corrupted instance. The regression suite for these cases is `crates/core/tests/hardening.rs`, which runs each case on a 1 MiB thread.

### Native mobile binding

`crates/ffi` (`littlepress-answer-ffi`) exposes the compiler as a C ABI static library, so it needs no runtime beyond the app. On iOS it ships as the separate `LittlePressLocalAnswers` Swift package (`generation/answer-core/swift`), which returns `SurfaceArtifact` JSON and does not depend on the renderer SDK. Script blocks keep the server's rule that only a checked program runs: the Host lists the programs (`lp_answer_extract_script_programs`), checks them with the optional `LittlePressAegisCheck` product (the browser build of `generation/aegis-check` in a `WKWebView`), and passes the verdicts to the compile. See the [answer-core README](../../generation/answer-core/README.md#on-device-answers-on-ios) for the build and its limits.

## 5. Verification Commands

From the repository root:

```bash
# Rust core unit + conformance tests
cargo test --manifest-path generation/answer-core/Cargo.toml -p littlepress-answer-core

# Build WASM package into generation/answer/wasm/
./generation/answer-core/scripts/build-wasm.sh

# Cross-runtime Rust / Python / Node round-trip verification
./generation/answer-core/scripts/verify-core.sh

# Full generation module gate (Rust + WASM + Python + TS + aegis-check + typeset)
./generation/scripts/check.sh

# Full DSH plugin build & test
./integrations/scripts/build-dsh-plugin.sh
```
