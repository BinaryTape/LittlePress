# Web + Python service example

This example shows the full customer-owned path: a React browser declares the protocol and catalog exported by the installed Web renderer, a Python BFF checks that exact target with the same server credential used for generation, and the BFF streams Widget or Report events back to the browser. The credential never enters browser code.

The example supports Widget and Report success, the Report API's real `missing_material` failure, cancellation before or after the first event, saved-result reopening after a process restart, and a simulated `ticket.escalate` action. A successful terminal result is written atomically under `LITTLEPRESS_SAVED_DIR`. Failed or cancelled runs do not replace an earlier result.

## Install from the delivery package

Run these commands from this directory. They install public Python dependencies from your configured PyPI source, then install the two LittlePress wheels from the delivery package. The delivery package does not include a public-dependency wheelhouse.

```bash
uv sync --frozen --no-dev
uv pip install --python .venv/bin/python \
  ../../client/files/littlepress_ui_foundation-1.0.0-py3-none-any.whl \
  ../../client/files/littlepress_harness_integrations-1.0.0-py3-none-any.whl

corepack pnpm --dir frontend install --frozen-lockfile
```

After installing the LittlePress wheels, use `uv run --no-sync` as shown below.
An exact `uv sync` removes packages outside this example's public-dependency lock,
including the separately installed wheels. If you run it again, repeat
the wheel-install command before starting the BFF.

The frontend installs the renderer from the same release as the server. Its `pnpm-workspace.yaml` maps that dependency to `../../../client/files/littlepress-renderer-web-1.0.0.tgz` from its own directory, which is the same delivery file named by the client manifest. React and the other public frontend dependencies come from your configured npm source.

When moving this dependency into your own pnpm project, keep the workspace override and adjust its local archive path. A version-only dependency on `@littlepress/renderer-web` makes the package manager look for it on the public registry. For npm or Yarn, use the manager's syntax for a local `.tgz` dependency.

Set the BFF configuration in its process environment. `LITTLEPRESS_EXAMPLES_DIR` is the delivery package's top-level `examples` directory, which contains `widget.json` and `report.json`.

```bash
export LITTLEPRESS_API_BASE_URL=http://127.0.0.1:8080
export LITTLEPRESS_API_TOKEN=replace-with-a-server-credential
export LITTLEPRESS_EXAMPLES_DIR=..
export LITTLEPRESS_SAVED_DIR=./saved-results
export LITTLEPRESS_GENERATION_ENGINE=offline

uv run --no-sync uvicorn app:create_app --factory --host 127.0.0.1 --port 8000
corepack pnpm --dir frontend dev
```

Open the URL printed by Vite. Use **Generate Widget** or **Generate Report** for successful flows. **Show formal failure** sends a Report request without material and displays the server's `missing_material` refusal. **Cancel current stream** aborts only the open browser-to-BFF response; the BFF closes the SDK iterator, which asks the generation service to cancel the existing remote run.

Each completed result receives a server-generated `saved_id`. The list and detail endpoints read those JSON records after a restart without calling a generation endpoint. The app creates one process-level `HostBridge` and registers `ticket.escalate` once. Retrying one click with the same `invocationId` and content returns the original handler result; reusing that ID with different content returns a conflict; a new click uses a new ID. This in-memory deduplication does not continue across process restarts and does not coordinate multiple workers. A production Host that needs those guarantees must store its own idempotency records.

The Python bridge retains at most 10,000 invocation IDs per instance. At capacity
it removes the earliest-created completed record, so new clicks keep working; in-flight
records are never removed. It refuses a new ID only when all records are still
in flight. A duplicate uses its original receipt while its record remains; an
ID removed by eviction, a restart or another process can run again. There is no
fixed retention duration. Production actions such as payments need an
application-owned durable idempotency store, including after this window ends.

The SDK allows up to one second for a cancellation request after a disconnect. Cancellation is cooperative: a lost response or an unavailable service can leave the remote run's final status unknown. The example does not promise that cancellation avoids billing. If a compatibility check, transport read, or save fails after streaming has begun, the BFF sends a `failed` frame with stage `bff`; it does not claim that the generation service itself failed. Before streaming begins, upstream 401/403 and other 4xx responses except the formal 422 refusal become HTTP 502, since the browser does not own the service credential. The saved-results list skips unreadable records and logs their filenames so valid results stay available.

## Optional LangChain node

The core BFF does not require LangChain. To run the small fixed-material Report node, install the SDK's optional dependencies into the same environment and run the script against the existing service:

```bash
uv pip install --python .venv/bin/python \
  '../../client/files/littlepress_harness_integrations-1.0.0-py3-none-any.whl[langchain]'
uv run --no-sync python langchain_fixed_material.py
```

The script uses `engine="offline"`, so it makes no paid model call. It is one node script, not a second HTTP service.

## What the compatibility check proves

The browser reads `rendererProtocolVersion`, `rendererCatalogId`, and `rendererCatalogVersion` from the installed `@littlepress/renderer-web` package. Before every generation, the BFF calls the authenticated `GET /v1/catalogs` through `CloudGenerator.list_catalogs()` and requires an exact match for `protocol`, `protocol_version`, catalog ID, and catalog version. It never selects the first catalog, rewrites a version, or falls back silently.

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
