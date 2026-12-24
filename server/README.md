# LittlePress Server

The same generation API runs on a workstation or as a self-hosted service.
It validates requests, calls Generation Core and returns A2UI artifacts and
run events. A Host application renders the results and executes business
actions. Use the [API reference](../playground/web/content/docs/en/reference/api.mdx)
for client behavior and [self-hosted setup](../playground/web/content/docs/en/self-hosted-setup.mdx)
to build and install an offline bundle.

## Host component declarations

`/v1/widget-generations` accepts `render_target.host_components`, and
`server/contracts/openapi.json` lists the field.

- A malformed declaration gets 422 (`retryable: false`).
- On a live run, the model sees each declaration in its prompt and may place one
  with `<ui-host>`. The artifact then carries a `host:` node that the compiler
  checked against the declaration.
- An offline run (`?engine=offline`) uses no model and places none. A
  question-only request places none either: when the model writes the material
  first, the widget is built without `host_components`, because that material is
  not the Host's data.

See [Host Components](../docs/architecture/host-components.md#status).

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

## Metrics

Set `LITTLEPRESS_METRICS_ENABLED=true` to serve Prometheus text format 0.0.4 from
`GET /metrics`. It is off by default and the route is not mounted otherwise
(404). Like `/internal/diagnostics`, it is private (absent from
`contracts/openapi.json`) and requires the shared `Authorization: Bearer <token>`.
The registry lives in this process (`littlepress_api/platform/metrics.py`), adds no
dependency, and resets on restart; run one scrape target per replica.

Privacy: metrics are aggregate. Label values come from closed sets (product, the
deployment's configured model ids, including those a key change binds later, plus `offline`, outcome, contract error code,
answer diagnostic code, answer format); anything else becomes `other`. No question,
answer, prompt, model output, run ID, idempotency key or tenant value is a label.
Each metric holds at most 256 label combinations; extra ones are dropped and counted in
`littlepress_metrics_dropped_series_total`.

| Metric | Type | Labels | Meaning |
| --- | --- | --- | --- |
| `littlepress_generation_runs_total` | counter | `product`, `model`, `outcome` | Finished runs (`completed`, `failed`, `cancelled`); a run closed by a cancel or an internal error is counted as `cancelled` or `failed` too |
| `littlepress_generation_errors_total` | counter | `product`, `code` | Failed runs by contract error code |
| `littlepress_generation_first_output_seconds` | histogram | `product`, `model` | Run acceptance to the first `progress` or `surface` event (`started` is sent before any model work and is not counted) |
| `littlepress_generation_duration_seconds` | histogram | `product`, `model`, `outcome` | Run acceptance to its end |
| `littlepress_generation_runs_with_extra_model_calls_total` | counter | `product`, `model` | Runs that made more than one model call (repair or retry) |
| `littlepress_generation_extra_model_calls_total` | counter | `product`, `model` | Calls beyond the first |
| `littlepress_generation_tokens_total` | counter | `product`, `model`, `direction` | Provider input and output tokens |
| `littlepress_answer_compiles_total` | counter | `format` | `POST /v1/answers/compile` calls with `done=true` |
| `littlepress_answer_diagnostics_total` | counter | `code` | Entries of `diagnostics` (such as `unknown_tag`) in compiled answers with `done=true` |

`product` is `widget` or `report`. Buckets (seconds) are 0.1 to 320 on a roughly
doubling scale. A run with extra model calls is a repair or a provider retry; the
server cannot tell them apart. Not exported yet: per-tag counts (the tag is
only in the diagnostic's message text), Aegis check rule rejections and LPML repair stages;
these live inside Generation Core.

Scrape config:

```yaml
scrape_configs:
  - job_name: littlepress
    metrics_path: /metrics
    authorization: { type: Bearer, credentials_file: /etc/prometheus/littlepress-token }
    static_configs: [{ targets: ["littlepress.internal:8000"] }]
```

Suggested Grafana panels:

- Extra-call rate: `sum(rate(littlepress_generation_runs_with_extra_model_calls_total[1h])) by (model) / sum(rate(littlepress_generation_runs_total[1h])) by (model)`
- Diagnostics rate: `sum(rate(littlepress_answer_diagnostics_total[1h])) by (code) / scalar(sum(rate(littlepress_answer_compiles_total[1h])))`
- First-output latency p95: `histogram_quantile(0.95, sum(rate(littlepress_generation_first_output_seconds_bucket[5m])) by (le, product, model))`
- Failure rate: `sum(rate(littlepress_generation_runs_total{outcome="failed"}[15m])) / sum(rate(littlepress_generation_runs_total[15m]))`

## Aegis programs

Set `LITTLEPRESS_AEGIS_PROGRAMS_ENABLED=true` to have the configured model write
Aegis programs for the Playground's Aegis Live. `./scripts/dev.sh` sets it. The
route is private (absent from `contracts/openapi.json`), takes the service token,
and answers `404` when it is off.

`POST /internal/aegis-programs` takes `request` and, optionally, `context`,
`language`, `words`, `base` (`spec`, `source` and `scene_scripts` of the program
to change), `values`, `addendum`, `checks`, `scene_scripts` and
`reasoning_effort` (`server/api/src/littlepress_api/aegis/routes.py`). The answer is an SSE
stream:

| Event | Data |
| --- | --- |
| `progress` | `step` that begins (`write`, `revise`, `rewrite_whole`, `rewrite`, `check`, `fix`, `polish`), `ms`, `output_tokens` |
| `program` | `title`, `usage`, `changes`, `inputs`, `spec`, `source`, `compiled`, `runtime`, `scene_scripts`, `timing` |
| `failed` | `reason`, for the person, and `timing` |

A program can take up to five model calls of 90 s each, so a comment line keeps
the connection open every 15 s. Closing it stops the work. At most 8 programs are
written at once and 2 checked at once (`AEGIS_LIVE_MAX_CHECKS`). The server keeps
nothing between requests. Each check needs Node 24 and
`generation/aegis-check`, which the image contains. See
[programs written into a conversation](../generation/README.md#programs-written-into-a-conversation).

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
