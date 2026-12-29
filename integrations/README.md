# LittlePress Harness Integrations

- **Python SDK** for Python backends that call the generation API or handle
  Widget actions. It also includes adapters for LangChain and LangGraph, and
  for Google ADK.
- **TypeScript SDK** for Node.js backends. It is included in the self-hosted
  bundle as an installable package.
- **DeepSeek Harness plugin** for people who want read-only LittlePress cards
  and optional interactive LP-MDX answers inside DeepSeek Harness. It uses the
  TypeScript SDK.

Use the [client installation guide](../playground/web/content/docs/en/self-hosted-setup.mdx#client-packages)
for registry packages and deployment bundle archives.

An agent harness runs your conversation and tools. The SDK sends the question,
answer, and selected tool results to the generation service. Your application
renders the resulting artifact and owns any action the user takes.

## Generate a Widget

```ts
import {
  CloudGenerator,
  DshAdapter,
  HostBridge,
} from "@littlepress/integrations";

// 1. Your business handlers. The bridge re-checks the allowlist and payload schema
//    before calling them. Use a stable invocation ID for retryable business actions.
const host = new HostBridge();
host.register("reservation.slot.select", async (event) => bookSlot(event.payload.item_id));

// 2. Inject the one generator this adapter will use.
const generator = new CloudGenerator({ baseUrl: littlePressUrl, apiToken });

// 3. Present the materials your application selected. Each new artifact reaches your renderer slot once;
//    renderer actions come back through the bridge.
const adapter = new DshAdapter({ generator, host, renderer: mySlot });
for await (const event of adapter.present({ question, answer, data, instructions, actions, requestId, locale,
                                           footprint, state, chrome, renderTarget })) {
  if (event.event === "failed") log(event.error);
}
```

Without a harness adapter, `host.attach(request, artifact)` gives you a bridge for
one rendered surface: `createActionEvent(...)` builds the correlated
`ActionEvent`, `dispatch(...)` validates and runs the registered handler.

Connect a Web renderer callback with
`surface.dispatch({ actionName: action.name, payload: action.payload, itemId: action.itemId })`.
The renderer's `itemId` comes from the repeated row's declared identity binding,
including a custom `id-path`; it is separate from your business `payload`.
The bridge rejects item-bound actions without this identity and rejects a payload
field bound to `/id` when it differs from `itemId`. Standalone buttons with only
data bindings do not need a row identity.

Python (`littlepress_integrations`) provides Cloud clients and the Host bridge;
both languages validate every request and event against the Foundation contracts.

### Choosing a deployment model

Read the authenticated model list before offering a model picker. The IDs are
deployment-specific; a model name may itself contain `/`, so pass the returned
`id` unchanged. An empty list with `null` defaults means the deployment currently
supports only `engine="offline"`.

```python
catalog = await reports.list_models()       # also available on CloudGenerator
report_model = catalog.defaults.report
```

```ts
const catalog = await cloud.listModels(signal);
const widgetModel = catalog.defaults.widget;
```

Set the chosen ID as the optional `model` field on a Widget or Report request.
Omit it to use that product's default. The SDK response types are `ModelCatalog`,
`ModelDefaults` and `ModelSummary` in Python and TypeScript.

### Reports (Python)

`CloudReportClient` sends a question, the answer your agent may already have
written, and your tool results to `/v1/report-generations` on your local Playground or
self-hosted server, and returns one of two outcomes:

```python
from littlepress_integrations import (
    CloudReportClient, ReportFailed, ReportReady,
)

reports = CloudReportClient(base_url="http://littlepress.internal:8080", api_token=token)
catalog = await reports.list_models()
outcome = await reports.generate({
    "request_id": "daily-2026-10-12",          # one attempt; also the Idempotency-Key
    "question": "How did each channel do yesterday?",
    "locale": "en",
    "model": catalog.defaults.report,              # or omit this field for the default
    "data": [{"tool": "get_channel_metrics", "arguments": {"date": "2026-10-11"},
              "result": {"channels": [{"channel": "Search", "leads": 340}]}}],
})
if isinstance(outcome, ReportReady):
    save(outcome.report)            # title, contents, issues and the body to render
    show(outcome.answer, outcome.issues)
elif isinstance(outcome, ReportFailed):
    retry_later() if outcome.retryable else alert(outcome.error)

usage = await reports.get_final_usage(outcome.run_id)
```

- **Ready**: `report` is the `ReportDocument` JSON to save and render; `answer` is a
  paragraph for a chat bubble taken from its first section. Show `issues` (conflicts
  and gaps a reader should check) with the report; `answer` does not mention them.
- **Failed**: `error` says why; `retryable` says whether a new attempt (with a new
  `request_id`) may succeed unchanged. `cancelled` is true for a cancelled run.

`stream(request, partial_ui=True)` yields every `ReportGenerationEvent` instead,
with a partial report each time a section is finished. `engine="offline"` builds a deterministic report for tests and CI.

## DeepSeek Harness

Once `@littlepress/dsh` is published to npm with an SDK release, install it
into a DSH profile. A profile is a named configuration under
`$DSH_HOME/profiles/` with its own plugins; `dsh web` boots the `web` profile,
so use `web` for DSH Web unless you run another profile:

```sh
dsh plugin --profile web add @littlepress/dsh
```

`dsh plugin` requires `--profile`. In DSH Web, **Plugins → Add plugin**
installs into the current profile instead.

To build from source instead, run `./integrations/scripts/build-dsh-plugin.sh`
from the repository root, then either use **Plugins → Add plugin** to enable the
absolute output directory (`build/littlepress-dsh` by default) or run
`dsh plugin --profile web add link:<absolute output directory>`. The script
builds the LP-MDX compiler (`generation/answer/`) first and bundles it with the
math typesetter assets (`assets/typeset/`). The output directory is the npm
package: it declares no dependencies, so npm never resolves the private
LittlePress workspace packages.

The bundle supports DSH `0.2.2-rc.3`, `0.2.2-rc.5` and `0.2.3-alpha.3`, the
exact versions it was tested on (declared in `engines.dsh` and the
`@deepseek-ai/dsh-*` `peerDependencies`). DSH refuses to install or start it
on any other version; add a version to both lists only after testing it.
The plugin requires Node 24 and DSH `0.2.3-alpha.3` requires Node
`^24.22.3 || >=26.13.1`, so that version needs Node `24.22.3` or a later 24.x.

The DSH Android developer build on `0.2.2-rc.5` can load the Host from a
local plugin archive. An Android chat renderer can receive snapshots and
updates through the `answer.presentation` SDK notification, request a fresh
snapshot with `littlepress/answer/resync`, and send a confirmation through
`littlepress/answer/dispatch`. The Android app supplies its native renderer
and the bundled Aegis runtimes used by program blocks.

The package is a bundle of three components, each with its own switch on the
bundle's Plugins page (`cordis.patch.yml` inserts all three):

| Component | Entry id | Module | Default | Settings |
| --- | --- | --- | --- | --- |
| **LittlePress cards** | `littlepress` | `@littlepress/dsh` | on | `interactiveAnswers` |
| **DSH model** | `littlepress-local` | `@littlepress/dsh/local` | on | none |
| **LittlePress service** | `littlepress-server` | `@littlepress/dsh/server` | off | `baseUrl`, `apiToken` |

- **LittlePress cards** renders answers and cards (the answer Host and the
  client renderer) and provides the `littlepress` service. Producers register
  card sources with it; the highest-priority source that is configured wins.
  Alone, it has no source: answers stay in DSH's native Markdown and
  `littlepress_widget` is not offered. Switching it off stops the other two,
  which inject its service.
- **DSH model** (priority 0). The model you selected in DSH writes LP-MDX
  answers and the component compiles them in the DSH Host process with
  `@littlepress/generation-answer`. It needs no LittlePress server, API URL,
  token, or provider key, makes no network request, and never reads the
  `LITTLEPRESS_API_*` environment variables.
- **LittlePress service** (priority 100). It calls the API at `baseUrl` with
  `apiToken` for the authoring guide, answer compilation, and widget cards, and
  outranks DSH model while an API URL is set (from settings or
  `LITTLEPRESS_API_BASE_URL`). `littlepress_widget` and automatic cards are
  offered only while it has both a URL and a token
  (`LITTLEPRESS_API_TOKEN` is the token fallback). A save stores the values
  without checking connectivity. The URL and token fields appear on the
  bundle's page only while this component is on.

The core entry still accepts the single-component keys `generationMode`,
`baseUrl` and `apiToken`, so older profiles load, but ignores them: re-enter
the URL and token on **LittlePress service** after switching it on.

With **LittlePress service** on, the Host sends the current question, answer, and successful
business tool results to the configured API. Use an internal URL for private
data. The browser does not receive the API token. Cards are read-only. Image
references in the saved card can be HTTP, HTTPS, or image data URLs. The
original answer
stays when generation is skipped, times out, or fails. DSH stores the complete
validated card in its own conversation history and can reopen it without
regeneration.

**Interactive answers** (`interactiveAnswers`, on by default) render whole
answers in place. Saving the switch takes effect starting on the next turn
without restarting DSH, while earlier turns keep their original mode. On an
enabled turn, the Host reads and caches the LP-MDX authoring guide (from the
bundled compiler with DSH model, from the API with LittlePress server), compiles the
model's streaming output into an interactive LittlePress surface (with local
controls, `littlepress.confirm` Host receipts without extra model calls, and
sandboxed `<script-block>` widgets), and saves the surface and compiled scripts
to DSH conversation history for replay across restarts. Saved surfaces from
either source reopen without a compiler. If reading the guide or compiling fails,
that turn falls back to DSH's native Markdown rendering without saving a broken
record.

Limits of DSH model:

- `<script-block>` programs are checked in process by the bundled Aegis checker,
  whose oxc parser runs as WASI WebAssembly, so the plugin needs no native
  binding. If the checker cannot load, each block shows its `fallback` text
  with a `script_unavailable` diagnostic.
- Formulas with CJK text in `\text{}` keep their TeX source, because the Noto
  Sans CJK font is not bundled.
- Switch on **LittlePress service** for CJK formulas and widget cards.

Restart Desktop after rebuilding the Host part of the plugin.

## LangGraph demo

The [LangGraph guide](../playground/web/content/docs/en/report/langchain.mdx)
shows where the Report node fits, and the
[Answer guide](../playground/web/content/docs/en/answer/index.mdx#in-a-langgraph-agent-langgraph)
shows `answer_node`, which has your chat model write an answer LittlePress
draws. For a runnable example, install the dependencies in
`integrations/python`, configure the service URL and token, then run the
example against an offline API:

```bash
export LITTLEPRESS_API_KEY="${LITTLEPRESS_TOKEN:-$(cat ~/.littlepress/token)}"
uv run --directory integrations/python --extra langchain \
  python examples/langchain/run_demo.py --base-url http://127.0.0.1:8080 --engine offline
```

The example writes a Report, a Widget and a drawn answer under `integrations/python/tmp/langchain-demo/`. Use `--help` on the checkpoint example `python/examples/langchain/restart_demo.py` to exercise the SQLite checkpoint flow.

## Google ADK demo

`littlepress_integrations.adk` connects a Google ADK `LlmAgent` to LittlePress
answers when your backend runs `Runner.run_async` itself:
`answer_callback(compiler)` goes in the agent's `before_model_callback`, and
`stream_answer(...)` wraps the run and adds the answer frames. The
[Answer guide](../playground/web/content/docs/en/answer/index.mdx#in-a-google-adk-agent-adk)
covers the text rules and failures. `adk web`, `adk api_server` and Agent
Engine are not supported, because they run the loop themselves.

The example uses a scripted model, so it needs no model key. Run it against a
LittlePress service:

```bash
export LITTLEPRESS_API_KEY="${LITTLEPRESS_TOKEN:-$(cat ~/.littlepress/token)}"
uv run --directory integrations/python --extra adk \
  python examples/adk/run_adk_demo.py --base-url http://127.0.0.1:8080
```

The agent writes one sentence, calls a tool, then answers. The same question
is asked with the switch on and then off. The drawn answer is saved to
`integrations/python/tmp/adk-demo/answer.json`.

[littlepress-adk-support-demo](https://github.com/BinaryTape/littlepress-adk-support-demo)
is a customer-support app with Gemini, a web frontend and action handlers. It
is the original implementation: it pins `littlepress-integrations==1.0.0` and
runs its own adapter instead of `littlepress_integrations.adk`. Use the bundled
example above for the current API.

## Public entries

TypeScript exports the root, `/cloud`, `/host`, and `/dsh` from
`@littlepress/integrations`. Python exposes `cloud`, `report`, and
`host` from `littlepress_integrations`. Install the `langchain` extra for the
LangChain adapter (`littlepress_integrations.langchain`) and the `adk` extra for
the Google ADK adapter (`littlepress_integrations.adk`).

- `CloudGenerator` validates requests and streamed events against the
  [Foundation contracts](../ui-foundation/surface/README.md). It checks request and run IDs,
  event order, and stream completion. Pass the service token to its
  constructor from your backend. Inject a transport for network-free tests.
- Use `partialUi: true` (TypeScript) or `partial_ui=True` (Python) to receive
  progress artifacts. Use `engine: "offline"` in a TypeScript request or
  `engine="offline"` in Python for deterministic generation.
- Python's `CloudGenerator.list_catalogs()` returns `CatalogTarget` values with
  the catalog and protocol IDs and versions. The caller selects the target.
- `CloudReportClient` returns `ReportReady` or `ReportFailed`. Its `stream` method
  yields `ReportGenerationEvent` values. After a terminal event, both Python
  clients expose `get_final_usage(run_id)` for the recorded `UsageSummary`.
  It raises `ValueError` while the run is still active.
- `HostBridge` and `SurfaceHostBridge` scope action events to an attached
  surface and validate payloads against your schema. Use a stable invocation
  ID and backend deduplication for actions that must execute once. The
  [action handling guide](../playground/web/content/docs/en/widget/handling-actions.mdx)
  explains the bridge's in-memory retention window.
- `checkAnswerAction` / `check_answer_action` check an event from an LP-MDX answer's
  button, image or form: the action is one of the answer's `actions`, the payload matches
  its `payload_schema`, and, given the answer's final artifact, the answer names the action.
  It raises `HostActionError` and runs nothing; both SDKs pass the cases in
  `typescript/test/fixtures/answer-action-check.json`.
- `LocalAnswerCompiler` (`integrations/typescript/plugins/dsh/src/local-compiler.ts`)
  has the same `compile()` and `getAuthoringGuide()` calls as `CloudAnswerCompiler` and runs
  `@littlepress/generation-answer` in process, so it needs no service. It lives in the
  DSH plugin, not the SDK package, which never imports the compiler. A rejected request
  raises the same `CloudHttpError` (status 422, `error.code` `validation`).
  It also implements `IncrementalAnswerCompiler.open()`: the TypeScript `AnswerStream`
  compiles the first snapshot and the finished answer with `compile()`, and between them
  feeds the session only the new text, so each step costs the delta instead of the whole
  answer. Two exceptions: once an LP-MDX answer contains a formula, each feed recompiles the
  session's whole text (still without a whole artifact compile, diff or contract check); once it
  contains a `<script-block>` or `<svg>`, the session gives up (`feed()` resolves `null`) and
  the stream sends whole compiles from then on.
  `CloudAnswerCompiler` has no `open()`, and the Python `AnswerStream` always compiles
  the whole text.
- `CloudAnswerCompiler` compiles an answer as it grows (`AnswerStream` drives
  it) and reads the LP-MDX authoring guide (`getAuthoringGuide()` /
  `get_authoring_guide()`). `answerSystemPrompt` / `answer_system_prompt` put
  the guide and the Host's section (`answerHostSection` /
  `answer_host_section`: instructions, actions, the shapes of `data`) into one
  system prompt; both SDKs write the same text, which
  `typescript/test/fixtures/answer-host-section.json` pins.
- `exports` lists the `/data/` paths (up to 16 unique JSON Pointers) that a
  `<download>` tag may offer the reader as a file; reading a path in `data`
  does not allow that. Pass the same list to the Host's section, which lists the
  paths after the data only when there are any, and to `AnswerStream` (or
  `answer_node`), which sends it with every compile. Both SDKs refuse a path
  that the compile request would refuse before sending anything.
- `DshAdapter` takes `{ generator, host, renderer }` and maps selected tool
  results to the Widget request. `createDshGenerateRequest` builds that request
  directly.

### Refresh Widget data

Use `updateData(request, runId, data)` or `update_data(request, run_id, data)`
to refresh a saved Widget. Apply the returned artifact when its revision is
newer, then reattach it to the Host. If the response was lost, read the current
artifact using `getArtifact(request, runId)` or `get_artifact(request, run_id)`
before issuing another write. Python's `get_artifact` also accepts the original
request ID in place of the request. See [Widget data updates](../playground/web/content/docs/en/widget/data-updates.mdx).

## When a generation fails

`CloudHttpError` carries the HTTP status and the service's error object when
one is present. `CloudProtocolError` indicates that request validation, a
create response, or an event stream failed its contract. If it occurred after
the service returned a run ID, the client attempts cancellation when it has
received no terminal event. Before making a new attempt, check whether that
run stopped. A new `request_id` starts a separate run.

The clients reconnect on early EOF, a transport failure, or a retryable HTTP
response on the event stream. They resume with `Last-Event-ID` and share one
reconnect budget (`maxReconnects` or `max_reconnects`, default 5). Set it to zero
to surface the first failure. Python also retries transport failures during
creation with the same request ID. Custom transports must supply decoded bytes
even if the response carries `Content-Encoding: gzip`. Once the reconnect
budget runs out, the client raises `CloudProtocolError` and attempts to
cancel the run.

An event-stream 404 with `run_not_found` means the contacted instance cannot
find the run for those credentials. Check the endpoint, credentials, and
instance before retrying. For terminal event and HTTP error fields, see the
[Widget API reference](../playground/web/content/docs/en/reference/api.mdx#widget)
and the [Report API reference](../playground/web/content/docs/en/reference/api.mdx#report-api).

## Development

```bash
./scripts/check.sh                         # whole module gate
corepack pnpm --dir typescript run check   # root SDK typecheck + tests + build
uv run --directory python --extra langchain --extra adk ruff check . && uv run --directory python --extra langchain --extra adk mypy src examples && uv run --directory python --extra langchain --extra adk pytest
```

The module gate also runs the DSH plugin's own typecheck, tests, and production
bundle build. The root SDK check alone does not check that separate workspace
package. The existing repository CI calls the module gate.

The same gate builds and installs the Foundation and Python SDK wheels into the
Web/Python example's frozen environment, then checks its formatting, types, and
tests. Private wheel dependencies use the SDK's frozen public-version constraints.
The cancellation regression uses real local HTTP/SSE connections for Widget and
Report, disconnecting both before the first event and after `started`. It requires
one remote cancellation, a `cancelled` run, and no saved result.

No test calls a model or an external service. The `langchain` and `adk` extras are
installed for the checks; tests prove the core package still imports without either.

The repository check installs the two built Python wheels in isolated customer
environments at the declared dependency floors and at the highest compatible versions
released at least seven days earlier. It runs client runtime tests in each. The floors
are tested once without the `adk` extra, because `google-adk` needs a newer `pydantic`
than the core package's floor, and once with it.
Canonical schema export is checked separately with Foundation’s locked Pydantic;
client applications use the fixed schema shipped in the wheel.

## License

Licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE) and
[NOTICE](NOTICE).
