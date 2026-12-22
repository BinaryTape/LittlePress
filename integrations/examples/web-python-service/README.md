# Web + Python service example

A React app and a Python backend-for-frontend (BFF) that generate LittlePress Widgets and Reports. The browser declares the protocol and catalog of its installed Web renderer, the BFF checks that exact target against the service with the server credential, and then streams Widget or Report events back to the browser. The credential never enters browser code.

The example supports Widget and Report success, the Report API's real `missing_material` failure, cancellation before or after the first event, saved-result reopening after a process restart, a simulated `ticket.escalate` action, and a live monitor whose data the Host refreshes without calling a model. A successful terminal result is written atomically under `LITTLEPRESS_SAVED_DIR`. Failed or cancelled runs do not replace an earlier result.

## Prerequisites

- Node.js 24 with Corepack (`corepack pnpm`) and `uv`. The example runs on Python 3.11 or later; `uv sync` installs one if needed.
- A running LittlePress service and a token it accepts. From a clone of this repository, start the local Playground in its own terminal at the repository root. It needs the Python version named in the repository's `.python-version`:

  ```bash
  uv python install "$(cat .python-version)"
  ./scripts/dev.sh --no-native
  ```

  It prints a `Playground token (Demo Apps)` line; the Cloud API accepts that token. Export `LITTLEPRESS_TOKEN` before starting to use your own value instead. Ports are chosen per run, and the BFF needs the `Cloud API` URL from `./scripts/dev.sh --list`. With `jq`:

  ```bash
  ./scripts/dev.sh --list | jq -r --arg checkout "$(basename "$PWD")" \
    '.instances[] | select(.checkout == $checkout) | .services[] | select(.role == "cloud") | .url'
  ```

  To use a deployed service instead, use its base URL and a server credential.

## Install

Run these commands from this directory. `@littlepress/web` comes from npm, and `littlepress-integrations` (with `littlepress-contracts`) comes from PyPI.

```bash
uv sync --frozen --no-dev
corepack pnpm --dir frontend install --frozen-lockfile
```

## Run

Start the BFF with the service URL and token. Replace two values: `<cloud-api-url>` with the `Cloud API` URL from `./scripts/dev.sh --list` (or your service's base URL), and `<token>` with the `Playground token (Demo Apps)` value (or your server credential). The BFF never sends the token to the browser.

```bash
export LITTLEPRESS_API_BASE_URL=<cloud-api-url>
export LITTLEPRESS_API_TOKEN=<token>
uv run --no-sync uvicorn app:create_app --factory --host 127.0.0.1 --port 8000 --timeout-graceful-shutdown 2
```

In a second terminal, start the frontend. Vite proxies `/api` to `http://127.0.0.1:8000`.

```bash
corepack pnpm --dir frontend dev
```

Optional BFF settings:

| Variable | Default | Purpose |
| --- | --- | --- |
| `LITTLEPRESS_GENERATION_ENGINE` | `offline` | `offline` builds results without calling a model. `live` uses the models configured on the service. |
| `LITTLEPRESS_EXAMPLES_DIR` | `samples/` | Directory with the `widget.json`, `monitor.json` and `report.json` request templates. |
| `LITTLEPRESS_LIVE_INTERVAL_SECONDS` | `2` | Seconds between live data updates, at least `0.5`. Each update is one write to the service. |
| `LITTLEPRESS_SAVED_DIR` | `./saved-results` | Where completed results and action receipts are written. |

## What you should see

Open the URL printed by Vite. The header reports "Renderer and service catalog match." once the BFF has checked the installed renderer against the service; a mismatch is reported there instead, and every generation request is refused.

- **Generate Widget** streams a "Cannot sign in" ticket card with an **Escalate** button. Clicking it shows "The demo escalation was recorded."
- **Generate live monitor** streams a card for a simulated filling line, then refreshes it every two seconds: four readings, a status chip that turns to **Warning** above 80 °C, and the latest events. **Stop live updates** ends the stream, and **Start live updates** on the saved card starts a new one.
- **Generate Report** streams a short report with a records table for the two sample channels.
- **Show formal failure** sends a Report request without material and displays the service's `missing_material` refusal.
- **Cancel current stream** aborts only the open browser-to-BFF response; the BFF closes the SDK iterator, which asks the service to cancel the remote run.
- **Saved results** lists completed runs. They reopen after a BFF restart without calling the service.

With `offline`, the Report says that no model read the data. Use `live` to see model-written text.

## Offline server bundle

The self-hosted server bundle ships this example under `examples/web-python-service/` next to `client/files/`, which holds the LittlePress packages built with that server. In the bundle, `frontend/pnpm-workspace.yaml` and `frontend/pnpm-lock.yaml` already point `@littlepress/web` at `../../../client/files/littlepress-web-<version>.tgz`, so the frontend install command above is unchanged. For Python, skip the registry LittlePress packages and install the bundled wheels:

```bash
uv sync --frozen --no-dev \
  --no-install-package littlepress-contracts --no-install-package littlepress-integrations
uv pip install --python .venv/bin/python \
  ../../client/files/littlepress_contracts-*.whl \
  ../../client/files/littlepress_integrations-*.whl
```

Then always start the BFF with `uv run --no-sync`: a plain `uv sync` or `uv run` replaces the bundled wheels with the registry packages. Other public dependencies still come from your configured PyPI and npm sources.

For the optional LangChain node below, install the bundled SDK wheel's `langchain` extra instead of the registry command:

```bash
uv pip install --python .venv/bin/python \
  "$(ls ../../client/files/littlepress_integrations-*.whl)[langchain]"
uv run --no-sync python langchain_fixed_material.py
```

## Saved results and the action bridge

Each completed result receives a server-generated `saved_id`. The list and detail endpoints read those JSON records after a restart without calling a generation endpoint. The app creates one process-level `HostBridge` and registers `ticket.escalate` once. Retrying one click with the same `invocationId` and content returns the original handler result; reusing that ID with different content returns a conflict; a new click uses a new ID. This in-memory deduplication does not continue across process restarts and does not coordinate multiple workers. A production Host that needs those guarantees must store its own idempotency records.

The Python bridge retains at most 10,000 invocation IDs per instance. At capacity
it removes the earliest-created completed record, so new clicks keep working; in-flight
records are never removed. It refuses a new ID only when all records are still
in flight. A duplicate uses its original receipt while its record remains; an
ID removed by eviction, a restart or another process can run again. There is no
fixed retention duration. Production actions such as payments need an
application-owned durable idempotency store, including after this window ends.

The SDK allows up to one second for a cancellation request after a disconnect. Cancellation is cooperative: a lost response or an unavailable service can leave the remote run's final status unknown. The example does not promise that cancellation avoids billing. If a compatibility check, transport read, or save fails after streaming has begun, the BFF sends a `failed` frame with stage `bff`; it does not claim that the generation service itself failed. Before streaming begins, upstream 401/403 and other 4xx responses except the formal 422 refusal become HTTP 502, since the browser does not own the service credential. The saved-results list skips unreadable records and logs their filenames so valid results stay available.

## Live data updates

`telemetry.py` stands in for your own data source, such as a PLC gateway, a historian or an MQTT feed. `SimulatedLine.next_data()` takes one reading and returns the card's data in the shape of `samples/monitor.json`. Replace `open_live_source()` with a lookup into your system. The BFF calls `next_data()` on a worker thread, so it may block on a network read.

`GET /api/saved/{saved_id}/live` streams Server-Sent Events for a saved Widget whose request `data` has a `device_id` that `open_live_source()` knows. Every `LITTLEPRESS_LIVE_INTERVAL_SECONDS`, the BFF:

1. reads the next values and calls `CloudGenerator.update_data()`. The service projects them through the plan it froze when the card was generated, increments the revision and returns the full artifact. No model is called;
2. checks the artifact against the renderer target, as it does before saving;
3. sends it to the browser, which applies it only when its `revision` is higher than the one shown.

The stream sends `live` first (with `interval_seconds`), then one `data` frame per update (`revision` and `artifact`), and `ended` after 150 updates. A refused or unreadable update ends it with `failed`, which carries the service's error. An error your source raises ends it with `failed` and the code `live_source`; the exception goes to the BFF log. The browser also stops when no frame arrives for three intervals plus ten seconds. When `details[].code` is `regenerate_required`, the card cannot take the new data in place and the browser asks for a new live monitor. Closing the tab or choosing **Stop live updates** cancels the stream.

Limits:

- A card has one live stream at a time; a second request returns HTTP 409. Every update increments the service revision, so two writers would interleave revisions that neither browser sees in full.
- The saved record keeps the generated snapshot. Updates are not written back, so a reopened monitor shows its first readings until live updates start again.
- Updates replace values only. Keep the shape the card was generated from: the same keys, the same value types, and an `id` on every row. A list may become empty later, but a list that was empty at generation has no block in the card, and filling it needs a new generation.
- Units are in the metric labels and values have fixed decimals. The Web renderer draws metric values longer than five characters smaller, so values whose width changed would jump between sizes.
- Each update is a round trip through the service, which suits readings every second or slower. Like the rest of this local demo, the route has no user authentication.

## Optional LangChain node

The core BFF does not require LangChain. To run the small fixed-material Report node against the same service from a clone, add the SDK's optional dependencies from PyPI for one run (in the offline server bundle, use the command under **Offline server bundle**):

```bash
uv run --no-sync --with 'littlepress-integrations[langchain]==1.0.0' python langchain_fixed_material.py
```

The script uses `engine="offline"`, so it makes no paid model call. It is one node script, not a second HTTP service.

## What the compatibility check proves

The browser reads `rendererProtocolVersion`, `rendererCatalogId`, and `rendererCatalogVersion` from the installed `@littlepress/web` package. Before every generation, the BFF calls the authenticated `GET /v1/catalogs` through `CloudGenerator.list_catalogs()` and requires an exact match for `protocol`, `protocol_version`, catalog ID, and catalog version. It never selects the first catalog, rewrites a version, or falls back silently.

Use `rendererProtocolVersion` (`"1.0"`) for `render_target.protocol_version`; catalog responses use the same value. The existing `rendererSpecVersion` and the artifact envelope use `"v1.0"`, the corresponding A2UI schema version. The BFF compares the complete artifact protocol descriptor with Foundation's `pinned_protocol_descriptor()` without changing either version string.

The BFF checks the completed Widget artifact or Report `body` again before saving it. This second check matters because a catalog query describes availability at one moment; the generated result is the object the browser will actually render.

## Action outcomes and lost responses

Before generation, the BFF checks that every selected backend action has a configured
handler in its application-owned `action_handlers` mapping. A missing handler
returns HTTP 422 before calling the generation service; per-request payload schemas
and `const` / `enum` restrictions remain in the request.

The browser provides one `actionHandler`, whose `canHandle` accepts only Host
`event` actions synchronously. `execute` and optional `canQuery`/`query` use the same
renderer invocation ID, original payload snapshot and saved Widget target. The BFF maps the simulated
escalation to `{ status: "succeeded", message }` only after saving its business receipt.
HTTP success alone does not confirm completion. Known pre-execution 404/422 refusals
map to `failed`; transport failures and other uncertain responses remain `unknown`.

Enable **Simulate a lost action response** before escalating a ticket. The BFF
saves the simulated business receipt, then responds with HTTP 504 and `unknown`.
Choose **Check result** in the card. The browser calls
`GET /api/saved/{saved_id}/actions/{invocation_id}` with the original ID; the route
reads the original receipt and never calls `dispatch`. Repeated reads return the
same receipt, including after restarting the BFF. Missing receipts remain unknown.

Receipts are atomic JSON files in the existing saved-results directory. This is a
simulated business write, not a production transaction or durable bridge deduplication.
In your app, authorize the query against the same account and object as execution,
and query your existing business operation store. The sample assumes the existing
local-demo trust model and has no production user authentication.

A local app action follows the same callback: check `kind === "event"` and the
registered name, open your own editor, then return
`{ handled: true, outcome: { status: "succeeded", message: "Editor opened." } }`.
The LittlePress service receives its declaration and payload schema, never that code.
