# LittlePress Self-Hosted Server Package

This package runs the LittlePress generation API on your own Linux server. Installation requires no container registry access and no Python, `jq`, or `uv` on the host. Prerequisites are Docker Engine, Docker Compose v2, Bash, and `sha256sum` (or `shasum`). LittlePress is licensed under the Apache-2.0 License (`LICENSE`); third-party attributions are listed in `NOTICE` and inside each client package's `NOTICE`.

The package runs a single API container with no database. Runs are stored in API process memory: finished runs are retained for 24 hours after their last update, up to 500 finished runs (oldest finished evicted first; in-flight runs are not evicted). **Restarting or recreating the container clears all runs.** After eviction or restart, `GET`, `/events`, and `/data-updates` for old run IDs return `404` (`run_not_found`), and reusing a previous `Idempotency-Key` starts a new run. Your application should persist any generated artifacts it needs to reopen later.

## Supported Environment

- **Production platform:** `linux/amd64`.
- **Installer user:** Must be able to run `docker info` and `docker compose version` and create files in the package directory.
- **Network:** Installation and offline checks require no internet access. Once live models are configured, the API container needs network access to your chosen model provider endpoints.
- **macOS:** Apple Silicon amd64 emulation can rehearse commands, but it is not a supported production environment.

Both Docker's classic image store and the containerd image store (default on fresh Docker 29 installs) are supported: `manifest.json` records digests for both stores and verifies whichever store is active. Do not switch Docker's image store on a running installation, as previously loaded images and containers become invisible after switching.

The package runs on one host with a single API container. The container runs as
UID `10001` and serves HTTP on port `8080`. The published host address is
loopback by default. The `GET /health` probe is unauthenticated and returns
service metadata. Use the reverse proxy to control who can reach it.

The package has no built-in billing, multi-instance clustering, or automatic
telemetry. Size the machine for your request volumes and model latency.

## Installation

Extract the archive and run from the package root:

```bash
./littlepress install
./littlepress check
```

`install` performs these steps in order:

1. Verifies `SHA256SUMS`.
2. Loads the container image from `images/api.tar`.
3. Verifies that the loaded image ID and platform match `manifest.json`.
4. Creates `config/instance.env` and `secrets/` (including a randomly generated `secrets/LITTLEPRESS_TOKEN` and an empty model key file) only when those files do not already exist. Existing configuration and secrets are preserved.
5. Starts the service under Compose project name `littlepress-onprem` with `--pull never`.
6. Waits for `GET /health` to return `status: "ok"`.

The API binds to host `127.0.0.1`, port `8080` by default. To change the port, set `LP_API_PORT` in `config/instance.env` and run `./littlepress start` (adjust the URLs below accordingly). Terminate TLS in a reverse proxy on the same host forwarding to loopback:

- Set the proxy read timeout to at least **310 seconds** (synchronous Report requests wait up to 300 seconds).
- Set the maximum request body size to at least **4 MiB**.
- Disable proxy response buffering for `text/event-stream` SSE endpoints.

Every route except `GET /health` requires `Authorization: Bearer <token>`. Do not edit the checksum-verified `docker-compose.yml` to expose non-loopback ports or unsupported profiles.

## Client Artifacts and Integration Example

Full bundles include `client/client-manifest.json`, `client/files/`, and `examples/web-python-service/`. `client-manifest.json` records the package names, versions, sizes, and SHA-256 hashes for all five client artifacts (Python contracts wheel, Python SDK wheel, TypeScript contracts tarball, TypeScript SDK tarball, and Web renderer tarball). The root `manifest.json` pins the client manifest path and hash, and `SHA256SUMS` covers the packaged bytes.

See `examples/web-python-service/README.md` for installing the Python wheels and Web renderer tarball into a backend + React app. Public PyPI and npm dependencies come from your configured package registries and are not mirrored inside the server bundle.

Server-only rehearsal bundles omit those three paths; all server commands below work identically.

## Verification

`./littlepress check` uses bundled non-sensitive sample payloads with `engine=offline` (no model calls):

- Confirms `GET /health` returns `200` with `status: "ok"`.
- Confirms an unauthenticated API request returns `401`.
- Generates one Widget and one Report to `completed`.
- Writes `checks/result.json` containing only run IDs, status URLs, usage summaries, and SHA-256 hashes of final artifacts (no requests, artifacts, or tokens).

## Daily Operations

```bash
./littlepress start
./littlepress stop
./littlepress status
./littlepress logs
```

- `stop` stops the container. Docker Compose waits up to `150` seconds before force-killing; the API uses up to `120` seconds to drain in-flight reports and the remaining time to exit cleanly. The same drain applies whenever `start` or `recover` recreates the container. Any runs in memory are cleared on recreation.
- `start` recreates the API container with the current `config/instance.env` and `secrets/`. Run `./littlepress start` directly after editing configuration without running `stop` first. If the token file is missing, `start` exits before calling Compose and prints the `recover token` command.
- `logs` prints the last 200 log lines. The API's error boundary omits tokens and business payloads, but still review logs under your organization's policy before sharing them.

## API Token

The installer generates `secrets/LITTLEPRESS_TOKEN` without printing it to the terminal. Export it to a mode `0600` file readable by your backend service:

```bash
./littlepress export-credential /secure/path/littlepress.token
```

Keep this token strictly on your backend; never expose it to browsers. The `secrets/` directory has mode `0700`, and individual files inside it have mode `0644` so Docker Compose can mount them read-only into the container running as UID `10001` while preventing other host accounts from traversing `secrets/`.

Test an offline Widget generation (use a fresh `Idempotency-Key` for each new attempt):

```bash
LP_TOKEN="$(< /secure/path/littlepress.token)"
curl --request POST \
  'http://127.0.0.1:8080/v1/widget-generations?engine=offline' \
  --header "Authorization: Bearer ${LP_TOKEN}" \
  --header 'Idempotency-Key: onprem-curl-widget-001' \
  --header 'Accept: application/json' \
  --header 'Content-Type: application/json' \
  --header 'Prefer: respond-async' \
  --data @examples/widget.json
unset LP_TOKEN
```

This returns HTTP `202` with `status_url` for polling the terminal state. Replace `Prefer: respond-async` with `Prefer: wait=120` to wait synchronously.

## Configure Live Generation

Set the endpoint and model in `config/instance.env`. For example:

```dotenv
LITTLEPRESS_MODEL_BASE_URL=https://api.openai.com/v1
LITTLEPRESS_MODEL=gpt-6-luna
```

Put your provider key in the existing `secrets/LITTLEPRESS_MODEL_API_KEY` file.
An endpoint that requires no key can use the empty file. Optionally set
`LITTLEPRESS_REPORT_MODEL` and the reasoning settings in `config/instance.env`.

Run `./littlepress start` to apply the settings and `./littlepress models` to
inspect the active models. With the endpoint and model left empty, the API can
still serve offline generations.

For a disconnected network, point `LITTLEPRESS_MODEL_BASE_URL` at an
OpenAI-compatible inference service on that network. Atlas can use an optional
local ONNX encoder for icon matching. Supply `LITTLEPRESS_ICON_MODEL_PATH` with
a model available to the API container to enable it. When the encoder is absent,
icon matching uses keyword search and does not download a model at runtime.

## Credential Recovery and Rotation

If `secrets/LITTLEPRESS_TOKEN` is missing, unreadable, or potentially compromised, generate a replacement token:

```bash
./littlepress recover token
./littlepress export-credential /secure/path/new-littlepress.token
./littlepress check
```

The new token takes effect immediately and invalidates the old token without printing the value. To restore or rotate a provider key, replace `secrets/LITTLEPRESS_MODEL_API_KEY` and run `./littlepress start`.

## Upgrades and Rollbacks

Run `./littlepress check` in the current directory and keep the old package directory for rollback. Stop the old instance, copy `config/` and `secrets/` into the freshly extracted new package directory, then install and verify:

```bash
cd /path/to/old-littlepress
./littlepress stop
cp -a config secrets /path/to/new-littlepress/
cd /path/to/new-littlepress
./littlepress install
./littlepress check
```

Do not run `install` in the new directory before copying `config/` and `secrets/`. Preserving `secrets/` keeps existing client tokens and provider keys working without client changes. Confirm `secrets/` remains mode `0700` and files inside it remain mode `0644`. In-memory runs do not carry over across upgrades.

To roll back, stop the new instance and run `./littlepress start` in the previous package directory.

## Support Information

When reporting an issue, include only non-sensitive details:

- Package version, source commit, and image ID from `manifest.json`
- Failing command and step
- Non-sensitive `GET /health` output
- Run IDs, usage, and hashes from `checks/result.json`
- `error.code`, `details[].code`, and `details[].path` from error responses

Never send `secrets/`, full requests, generated artifacts, provider keys, API tokens, hostnames, or internal network addresses.
