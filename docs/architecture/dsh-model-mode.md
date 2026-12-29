# DSH Plugin Components

The DSH plugin (`@littlepress/dsh`, `integrations/typescript/plugins/dsh/`) is a bundle of three components. Which producer components are on decides who compiles LP-MDX answers; there is no mode setting.

| Component (entry id) | Module, source file | Needs | Interactive answers | Widget cards |
| --- | --- | --- | --- | --- |
| LittlePress cards (`littlepress`) | `.`, `src/tool.ts` | Nothing | Renders them; compiles nothing itself | Offers `littlepress_widget` while a widget source is configured |
| DSH model (`littlepress-local`) | `./local`, `src/local.ts` | Nothing: no server, token, or provider key | Compiled in the DSH Host process | None |
| LittlePress service (`littlepress-server`) | `./server`, `src/server.ts` | `baseUrl` and `apiToken` (or `LITTLEPRESS_API_BASE_URL` / `LITTLEPRESS_API_TOKEN`) | Compiled by the LittlePress API | Automatic cards and `littlepress_widget` |

Both producers yield the same `SurfaceArtifact` / `SurfaceUpdate` contracts and render through the same Web renderer. DSH stores compiled artifacts and scripts in conversation history, so a conversation saved with either source reopens without a compiler.

## How it works

LP-MDX answers are written by the model DSH already runs for the session. The plugin never calls a model itself (`tool.ts` injects only `agents`, the producers only `littlepress`). The only work behind a LittlePress server is the deterministic compiler and the authoring guide text:

- `GET /v1/answers/authoring-guide` and `POST /v1/answers/compile` for the LittlePress service component (`CloudAnswerCompiler`, `integrations/typescript/src/cloud.ts`);
- `authoringGuide()` and `compileAnswerArtifact()` from `@littlepress/generation-answer` for DSH model.

Both run the same compiler, the Rust core in `generation/answer-core/` ([architecture](answer-rust-core.md)). The server calls it through the Python extension. DSH model calls it through `@littlepress/generation-answer` (`generation/answer/`, owned by `generation`), a TypeScript face over the core's WebAssembly build. A new LP-MDX tag or rule is written once, in the core.

Formula typesetting, script checks, code highlighting, and the contract check on an attached widget run outside the core, once in Python and once in TypeScript. The goldens in `generation/answer/test/parity/` are recorded from the Python face, and `generation/answer/test/parity.test.mjs` checks that the TypeScript face gives the same output. `generation/scripts/check.sh` runs that suite, so a change that alters a recorded output fails there until the goldens are recorded again:

```bash
uv run --directory generation python scripts/export_answer_parity.py
```

The recorder runs the Python answer tests and keeps the compile calls they make, up to 3 MB of cases. To compare the two faces on every call, record the whole corpus elsewhere and point the suite at it:

```bash
uv run --directory generation python scripts/export_answer_parity.py --full --out "$PWD/tmp/answer-parity"
LITTLEPRESS_PARITY_DIR="$PWD/tmp/answer-parity" corepack pnpm --dir generation/answer test
```

`LocalAnswerCompiler` (`integrations/typescript/plugins/dsh/src/local-compiler.ts`) wraps `@littlepress/generation-answer` behind the same `compile()` and `getAuthoringGuide()` calls as `CloudAnswerCompiler`. `AnswerStream`, `answerSystemPrompt`, and the plugin's answer host use either one unchanged. A rejected request (`AnswerRequestRejected`) raises the `CloudHttpError` the service produces: status 422, `error.code` `validation`, `error.retryable` false, and one `details[]` entry with the rejection `code` and `path`. The SDK package does not depend on `generation-answer`; only the plugin does, so the client-artifact build compiles the SDK against built contracts alone.

### Card sources

The core component provides the cordis service `littlepress` (`LittlePressService`, `src/service.ts`). A producer injects it and registers a `CardSource` inside `ctx.effect`, so the source leaves when the producer is switched off:

```ts
ctx.effect(() => ctx.littlepress.register({ id, priority, answers: () => compiler, widgets: () => generator }));
```

- `answers` returns an `AnswerCompiler` (`compile()` and `getAuthoringGuide()`); `widgets` returns a widget `Generator`. Either may return `undefined` while unconfigured.
- `answerCompiler()` and `widgetGenerator()` walk the sources by descending `priority` and return the first available one. LittlePress server registers 100 and DSH model 0, so the server wins when both are on and an API URL is set; without a URL, DSH model keeps compiling.
- The answer Host (`AnswerHostController`) asks `answerCompiler()` at each turn start and keeps that compiler, its guide, and `interactiveAnswers` for the whole turn. Switching a component takes effect on the next turn.
- `littlepress_widget` registers with `when: () => widgetGenerator() !== undefined`, which DSH checks on every step; automatic cards use the same check and run only on turns without interactive answers.
- DSH model keeps one `LocalAnswerCompiler` (`src/local-answers.ts`) per Host process. It never reads `baseUrl`, `apiToken`, or the `LITTLEPRESS_API_*` environment variables.
- The producers inject `littlepress`, so switching the core off stops them.

`interactiveAnswers` (core, default `true`) is the only presentation for DSH model.

### Follow-ups and sources

Both producers get the same Host features, because the answer Host (`src/answer-host.ts`) supplies them to whichever compiler is active.

- **Follow-ups.** A `<follow-up query="…">label</follow-up>` button sends the renderer event `followUp {query}`. The client forwards it through `dispatchAction`, and the Host calls `agent.followup()` with a user message holding the trimmed query (1 to 2000 characters), so the question runs as the next turn of the same conversation. `attachAnswerHostToAgent` records each session's agent for this. A conversation that is not open in DSH answers `unavailable`. When a model omits the label body (for example `<follow-up query="…"/>`), the compiler uses `query` as the button label so the suggestion still renders; only a missing/blank `query` or element markup in the body degrades to `invalid_follow_up`.
- **Sources.** `answerSources()` (`src/sources.ts`) reads this turn's DSH tool results in order and numbers them `s1`, `s2`, and so on. A repeated page or file range keeps its first id. It stops at the 64 that `AnswerCompileRequest.sources` allows.
  - `web_search`: the `- [title](url) — summary` lines under `Sources:`.
  - `web_fetch`: a 2xx `Fetched <url> (HTTP <status>)` result. The title is the first heading, else the host and path.
  - `read`: the `<path>` plus its numbered lines, kept as a `code` source with whole lines up to the 4000-character preview, or as a `file` source when the window is empty.

  Only `https` pages are kept. Titles and file names are cut to 200 characters, sites to 120 and excerpts to 500, and leading Markdown heading marks are dropped. The Host lists the sources in the prompt, with an instruction to cite them by id, and sends them with every compile of the step. `<cite source="id"/>` then renders a pill and the answer's Sources panel.
- **Opening a code or file source.** The renderer offers `openSource {id}` only when the Host's `canHandle` accepts it. DSH has no API to open a single file (`dsh-host-open-in-app` opens directories), so the client declines `openSource`. Code sources show their preview with no open button.

### Settings and migration

`cordis.patch.yml` inserts the three entries; `littlepress-server` starts with `disabled: true`. Titles and descriptions come from `locale/<lang>.json` for the core and `locale/<subpath>/<lang>.json` for the others, exported as `./locale/*.json` and `./<subpath>/locale/*.json` in `package.json` (DSH resolves a subpath component's metadata from the latter).

The bundle page (`settings-client.tsx`, slot `plugins.bundle.config`) shows the **Interactive answers** switch while the Host serves `littlepress`, and the API URL, token, and privacy note while it serves `littlepress-server`. One `configForms.whileServed` registration per namespace tracks this, because `whileServed` runs its callback once when the first listed namespace appears. Switching a component off removes its namespace from the served set, so its section disappears. The client half lives with the core row, so the whole page goes away when the core is off.

The core `Config` still accepts `generationMode`, `baseUrl`, and `apiToken` (hidden, `apiToken` still a redacted secret), so an entry that carries them still loads. Nothing reads them. Saved answers keep the record type `plugin:littlepress/answer` and reopen without a compiler, including compiled programs (`test/components.test.ts`).

## Bundling

`integrations/scripts/build-dsh-plugin.sh` builds the Foundation packages, `generation/aegis-check`, the core's WebAssembly module, `generation/answer`, the TypeScript SDK, and then the plugin. `integrations/typescript/plugins/dsh/scripts/build.mjs` in the plugin:

- copies the core's WebAssembly module to `assets/answer-core/littlepress_answer_wasm_bg.wasm`, which `@littlepress/generation-answer` reads from disk on its first call;
- bundles `@littlepress/generation-answer`, highlight.js, and the generated catalog validator (with its `ajv` runtime helpers) into the Host entries `dist/tool.js`, `dist/local.js` and `dist/server.js`, which share `dist/chunk-*.js` (ESM code splitting, so the `littlepress` service class exists once);
- marks `@littlepress/generation-aegis-check` external in `dist/tool.js`. Its dynamic import is never reached, because the plugin passes its own script checker (`bundledScriptChecker()`);
- bundles the Aegis UI checker (`generation/aegis-check`, `aegis-ui` entry) with QuickJS (singlefile) into `assets/aegis-check/check.mjs`. The oxc parser and transform are aliased to their WASI builds (`@oxc-parser/binding-wasm32-wasip1`, `@oxc-transform/binding-wasm32-wasip1`, loaded through `@napi-rs/wasm-runtime`), and their `.wasm` files are copied next to `check.mjs`. No native binding is needed, so one plugin directory serves every platform. The server and CLI keep the native bindings. `bundledScriptChecker()` pairs it with `assets/aegis-quickjs-ui/<version>/manifest.json` for the runtime pin through `aegisRunner()` from `@littlepress/generation-answer`;
- bundles `generation/typeset/src/typeset.mjs` (with opentype.js) into `assets/typeset/typeset.mjs` and copies the RaTeX package files it reads at run time (WASM engine, `fonts.css`, the `KaTeX_*.ttf` fonts, licences) into `assets/typeset/node_modules/ratex-wasm/`. `bundledTypesetter()` loads the engine from `../assets/typeset` relative to `dist/`, and falls back to the workspace package when running from source.

Measured on the default build (`build/littlepress-dsh`, 30.97 MB in all): the Host entries are `dist/local.js` 5.19 MB (mostly the generated catalog validator), `dist/tool.js` 0.14 MB, `dist/server.js` 1.6 KB and shared chunks of 0.31 MB, so a profile running only LittlePress service loads about 0.45 MB of Host code. `dist/client.js` is 2.31 MB (0.44 MB gzipped). `assets/answer-core/` is 3.41 MB, `assets/typeset/` 3.56 MB, `assets/aegis-check/` 6.34 MB (`check.mjs` 1.53 MB and the two `.wasm` files 4.81 MB), and `assets/aegis-quickjs-ui/` 9.07 MB (four runtime versions of 2.15 to 2.45 MB each). One check of a small program takes about 16 ms with the WASI bindings and the first about 63 ms, against 17 ms and 49 ms with the native bindings. Node prints one `ExperimentalWarning` for `node:wasi` on the first check.

### Degraded features with DSH model

- **Script blocks.** Checked and compiled in process by the bundled checker. If `assets/aegis-check/` is missing or fails to load, the plugin logs one warning and the compiler keeps the block's `fallback` text, adds a `script_unavailable` diagnostic, and delivers no program. A program the checker refuses shows its fallback with `script_invalid`. `test/components.test.ts` covers these paths and `test/build.test.ts` checks the built bundle in a separate process.
- **Host-authorized images.** The checker pins each program to a runtime by what it uses (`generation/aegis-check/src/aegis-ui/check.ts`): `2.0.0` by default, `2.1.0` for `HostImage` or `CanvasExport`, `2.2.0` for cinematic 3D scenes, and `2.3.0` for instanced meshes, scene reflections, edge lines, board components or a `<ThreeScene>` (accepted only with `sceneScripts` on the check). The plugin bundles all four under `assets/aegis-quickjs-ui/<version>/`, and `bundledScriptChecker()` reads the manifest of the version the checker names, so every kind of program is delivered (`test/build.test.ts`). The plugin has no image reader for answers, so a `HostImage` shows its `alt` text in its fixed box instead of the picture.
- **CJK formulas.** The Noto Sans CJK SC font is not bundled (it is downloaded at image build time, see `NOTICE`). A formula with CJK text in `\text{}` keeps its TeX source. Other formulas are typeset locally.

## Boundaries

`docs/architecture/module-boundaries.toml`: `generation/answer` is a `generation` TypeScript root. `integrations` may depend on it alone, through `code_dependency_packages = { generation = ["generation/answer"] }`; any other `generation` path is refused. Only the plugin links the package, with `link:../../generation/answer` through the `pnpm-workspace.yaml` override. Run `python3 scripts/ci/check-repo-boundaries.py` after changing either.

## Verification

- `integrations/typescript/plugins/dsh/test/local-compiler.test.ts`: `LocalAnswerCompiler` compiles with `fetch` failing, returns the guide, maps rejections, and honors aborts.
- `integrations/typescript/plugins/dsh/test/components.test.ts`: DSH model alone makes no network call and offers no widget tool; LittlePress server alone uses the configured API and offers the tool; with both on the server wins and switching it off falls back on the next turn; an unconfigured server leaves DSH model in charge; the core alone has no source and ignores legacy keys; switching the core off stops services that inject `littlepress`; saved answers recompile to the same artifact; a script block falls back without failing.
- `integrations/typescript/plugins/dsh/test/build.test.ts`: the built bundle contains the compiler, typeset assets and checker assets; the built typesetter typesets a formula; the built checker passes a valid program and refuses a broken one.
- `integrations/typescript/plugins/dsh/test/config.test.ts`: defaults, legacy keys on the core entry, token redaction, and the settings page sections per served namespace.

## Open items

1. **Desktop check.** On DSH `0.2.2-rc.3` and `0.2.2-rc.5` Web UI in headless Chrome (light theme only), the bundle page lists the three components with their localized titles, LittlePress service starts off, toggling it shows and hides the API URL and token fields, and live answers compile and render in DSH model mode (including math, tables, Aegis `2.0.0`/`2.1.0` programs, confirmation actions, and cold-reload replay). On `0.2.3-alpha.3` Web UI in headless Chromium, the packed npm tarball installs with `dsh plugin --profile web add`, the bundle page lists the three components with LittlePress service off, and DSH model renders a live DeepSeek answer and a scripted answer (math, image, Aegis program, confirmation receipt, Stop, and replay after a restart without model calls). DSH Desktop itself and the dark theme are unchecked.
2. **Widget cards without a server.** The widget loop (LPML authoring, compile, repair, Atlas icon matching) is about 15,000 lines of Python. There is no TypeScript port, so widget cards need LittlePress server.
3. **Model access.** Whether `Agent.model.current()` is reachable from the plugin and whether DSH policy allows plugin `ctx.llm` calls are unverified. They matter only if widget cards move into the DSH Host.
4. **CJK font.** Ship the Noto Sans CJK SC font with the plugin, or accept the TeX fallback.
