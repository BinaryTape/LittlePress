# LittlePress Server

The same generation API runs on a workstation or as a self-hosted service.
It validates requests, calls Generation Core and returns A2UI artifacts and
run events. A Host application renders the results and executes business
actions. Use the [API reference](../playground/web/content/docs/en/reference/api.mdx)
for client behavior and [self-hosted setup](../playground/web/content/docs/en/self-hosted-setup.mdx)
to build and install an offline bundle.

## Host component declarations

The partner routes (`/v1/widget-generations` and the other routes that take a
`GenerateRequest`) accept `render_target.host_components` with the
`host-components-v1` capability, and `server/contracts/openapi.json` lists the
field. The server validates the declarations and answers 422 (`retryable: false`)
for a malformed one, but does not use them yet: no prompt or compile step reads
them, so the model never places a Host component and the response is the surface
the same request would get without declarations. See
[Host Components](../docs/architecture/host-components.md#status).

## Run locally

From the repository root:

```bash
uv run --directory server/api python -m littlepress_api.server
```

The server listens on `127.0.0.1:8080` by default. On loopback, it can create
a token file at `~/.littlepress/token` with mode 0600 and reuse it on restart.
For a non-loopback listener, supply an explicit token via `LITTLEPRESS_TOKEN`
or a file of that name inside `LITTLEPRESS_SECRETS_DIR`. A token is private
to the caller's backend. The local Playground relay adds it on the browser's
behalf. `GET /health` does not require credentials.

Test a request without a model key:

```bash
LP_TOKEN="${LITTLEPRESS_TOKEN:-$(cat "${LITTLEPRESS_DATA_DIR:-$HOME/.littlepress}/token")}"
curl -fsS 'http://127.0.0.1:8080/v1/widget-generations?engine=offline' \
  -H "Authorization: Bearer $LP_TOKEN" \
  -H 'Idempotency-Key: local-widget-1' \
  -H 'Content-Type: application/json' \
  -d @server/api/tests/fixtures/widget-request.json
```

A completed run returns an artifact and zero model calls. The
[Report quickstart](../playground/web/content/docs/en/report/quickstart.mdx)
shows the corresponding Report request. For live generation, see
[model configuration](../generation/README.md#model-configuration).

## Container and offline delivery

Build from the repository root so Docker can copy the generation and
contract packages:

```bash
docker build -f server/api/Dockerfile -t littlepress-api .
./scripts/ci/image.sh
```

The image binds to `0.0.0.0` inside the container and requires an explicit
token. The smoke test checks authentication, offline Widget and Report
generation, and a Widget data refresh. The
[offline bundle README](infra/onprem/bundle/README.md) ships with the installer.

## Runs and shutdown

Runs and replay buffers live in one process. Store important artifacts in
the caller. A restart clears the run records, and an idempotency key only
identifies the same request while its record is retained. A data refresh
compares and updates the revision atomically. Status reads return the latest
artifact, while previously emitted stream events retain their original data.

The service enters draining before waiting on open SSE connections. That
ordering lets detached work finish and close its stream before the server
waits on those connections. If a run never starts, draining releases its
idempotency key so the caller can retry. Keep
`LITTLEPRESS_CLOUD_SHUTDOWN_GRACE_SECONDS` below the process manager's stop
window. The offline bundle uses 120 seconds within a 150-second stop window.

## Internal diagnostics

Set `LITTLEPRESS_INTERNAL_DIAGNOSTICS_ENABLED=true` to capture run stages in
memory. Read them by run ID from `GET /internal/diagnostics/runs/{run_id}` with
the service token. The route is private and returns `Cache-Control: no-store`.
Playground needs its own `LITTLEPRESS_PLAYGROUND_INTERNAL_DIAGNOSTICS_ENABLED`
setting to display the captures through the same API connection.

Records expire after 24 hours. The recorder limits each run to 64 stages,
2 MiB overall, and 256 KiB per text field. There are at most 256 records and
16 active recorders. Captures can truncate or be skipped at capacity without
changing the generation result. Offline bundles keep this disabled.

Answer compilation logs the surface ID, revision, format, input size, and
diagnostic count. The response carries any value-free diagnostics. See the
[Answer API](../playground/web/content/docs/en/reference/api.mdx#answer).

## Local key management

`./scripts/dev.sh` sets `LITTLEPRESS_LOCAL_KEY_MANAGEMENT=true`; deployments
never do and configure the endpoint through the environment only. With it, the
server registers private routes behind the service token: `GET`/`POST
/internal/local-keys`, `PUT /internal/local-keys/model/selected`, `DELETE
/internal/local-keys/{id}`, `POST /internal/local-keys/test` and `GET
/internal/local-keys/selected` (`{revision, endpoint}`, for Playground's Aegis
assistant).

- A saved entry is a whole endpoint: `base_url`, `model`, optional
  `report_model` and `reasoning_effort`, and a key that may be empty. Entries
  live in `<LITTLEPRESS_DATA_DIR>/provider-keys.json` (mode `0600`); listings
  show only a key's last four characters.
- The `.env` endpoint is listed read-only as `env-model`. The last selection
  wins, and the selected endpoint is used as it is, never merged field by field
  with `.env` (`local_keys/manager.py`).
- The server checks the env files and the key file about once a second and
  rebuilds `/v1/models` and the generators off the event loop, swapping them in
  on it. An accepted run keeps the generator it started with. A half-edited
  `.env` keeps the previous endpoint and its key and reports the error.
- An unreadable `provider-keys.json` is never treated as empty: the loaded
  entries stay in use, and add, select and remove answer `409` until it is
  fixed.
- `test` calls the endpoint's `GET /models` without following redirects, within
  6 s for the whole call, and answers `ok`, `rejected`, `quota`,
  `rate_limited`, `no_listing` (404, 405 or a redirect), `unreachable`,
  `no_endpoint` or `unsupported`
  (`../generation/src/littlepress_generation/core/provider_probe.py`).

## Verification

Run `./server/scripts/check.sh` from the root for API tests, types, lint, and
OpenAPI freshness. `./scripts/ci/cloud.sh` also checks the offline installer.
Keep the OpenAPI schema and SDK types synchronized when changing a public
route. Responses and logs must leave out credentials, raw model text, and
business inputs.
