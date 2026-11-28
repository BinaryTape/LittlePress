#!/usr/bin/env python3
"""Package administration in the API image, reusing its model configuration validator."""

from __future__ import annotations

import argparse
from datetime import UTC, datetime
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import sys
import time
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


SECRET_MODE = 0o644
TOKEN_NAME = "LITTLEPRESS_TOKEN"
MODEL_KEY_NAME = "LITTLEPRESS_MODEL_API_KEY"


class AdminError(RuntimeError):
    """A safe operator-facing error that contains no credential value."""


def _load_json(path: Path, label: str) -> dict[str, Any]:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise AdminError(f"Cannot read valid JSON from {label}; restore or regenerate that file.") from exc
    if not isinstance(value, dict):
        raise AdminError(f"{label} must contain one JSON object.")
    return value


def _write_text(
    path: Path, value: str, *, overwrite: bool, mode: int = SECRET_MODE
) -> bool:
    if not overwrite:
        try:
            if path.exists():
                os.chmod(path, mode)
                return False
        except OSError as exc:
            raise AdminError(
                f"Cannot inspect {path.name}; check its owner and permissions."
            ) from exc
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(path.parent, 0o700)
    temporary = path.with_name(f".{path.name}.tmp-{os.getpid()}")
    try:
        with temporary.open("w", encoding="utf-8") as output:
            output.write(value)
        os.chmod(temporary, mode)
        os.replace(temporary, path)
        os.chmod(path, mode)
    finally:
        temporary.unlink(missing_ok=True)
    return True


def _read_secret(path: Path, label: str, recovery: str) -> str:
    try:
        value = path.read_text(encoding="utf-8").strip()
    except (OSError, UnicodeError) as exc:
        raise AdminError(f"Cannot read {label}. {recovery}") from exc
    if not value:
        raise AdminError(f"{label} is empty. {recovery}")
    return value


def _new_token() -> str:
    return secrets.token_urlsafe(32) + "\n"


def init_secrets(args: argparse.Namespace) -> None:
    """Create what is missing, never change what exists: a token and empty key placeholders."""
    directory = Path(args.secrets_dir)
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(directory, 0o700)
    created: list[str] = []
    if _write_text(directory / TOKEN_NAME, _new_token(), overwrite=False):
        created.append("API token")
    if _write_text(directory / MODEL_KEY_NAME, "", overwrite=False):
        created.append("model key placeholder")
    print("Initialized missing secret files without changing existing values.")
    if not created:
        print("All secret files already existed.")


def recover_token(args: argparse.Namespace) -> None:
    _write_text(Path(args.secrets_dir) / TOKEN_NAME, _new_token(), overwrite=True)
    print("Created a new API token. The previous token is now invalid.")


_SHA256_DIGEST = re.compile(r"sha256:[a-f0-9]{64}")


def validate_manifest(args: argparse.Namespace) -> None:
    manifest = _load_json(Path(args.manifest), "manifest.json")
    required = {
        "schema_version": 2,
        "platform": "linux/amd64",
    }
    for name, expected in required.items():
        if manifest.get(name) != expected:
            raise AdminError(f"manifest.json {name} must be {expected!r}.")
    if not isinstance(manifest.get("version"), str) or not manifest["version"]:
        raise AdminError("manifest.json version is missing.")
    if not isinstance(manifest.get("source_commit"), str) or not manifest["source_commit"]:
        raise AdminError("manifest.json source_commit is missing.")
    images = manifest.get("images")
    if not isinstance(images, dict) or set(images) != {"api"}:
        raise AdminError("manifest.json images must describe exactly the API image.")
    item = images["api"]
    if not isinstance(item, dict) or item.get("tag") != args.api_tag:
        raise AdminError("Loaded api image tag does not match manifest.json.")
    # Docker's classic image store reports the config digest (`id`); its containerd image store,
    # the default on new Docker 29 installs, reports the archive's manifest digest instead.
    known = (item.get("id"), item.get("manifest_digest"))
    if not all(isinstance(value, str) and _SHA256_DIGEST.fullmatch(value) for value in known):
        raise AdminError("manifest.json api image needs both id and manifest_digest.")
    if args.api_id not in known:
        raise AdminError("Loaded api image identity does not match manifest.json.")
    if args.api_platform != "linux/amd64":
        raise AdminError("The loaded image must report linux/amd64.")
    print("Manifest, image identity, and linux/amd64 platform match.")


def _http_json(
    method: str,
    url: str,
    *,
    token: str | None = None,
    payload: dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
    timeout: float = 10,
) -> tuple[int, dict[str, Any]]:
    body = None if payload is None else json.dumps(payload, separators=(",", ":")).encode()
    request_headers = {"Accept": "application/json", **(headers or {})}
    if body is not None:
        request_headers["Content-Type"] = "application/json"
    if token is not None:
        request_headers["Authorization"] = f"Bearer {token}"
    request = Request(url, data=body, headers=request_headers, method=method)
    try:
        with urlopen(request, timeout=timeout) as response:
            status = response.status
            raw = response.read()
    except HTTPError as exc:
        status = exc.code
        raw = exc.read()
    except (OSError, URLError) as exc:
        raise AdminError(f"Cannot reach the API at {url.split('/v1/')[0]}; check container health.") from exc
    try:
        value = json.loads(raw)
    except (UnicodeError, json.JSONDecodeError) as exc:
        raise AdminError(f"The API returned non-JSON data with HTTP {status}.") from exc
    if not isinstance(value, dict):
        raise AdminError(f"The API returned an unexpected JSON value with HTTP {status}.")
    return status, value


def _read_client_token(secrets_dir: Path) -> str:
    return _read_secret(
        secrets_dir / TOKEN_NAME, "the API token", "Run './littlepress recover token'."
    )


def export_credential(args: argparse.Namespace) -> None:
    output = Path(args.output)
    if output.exists():
        raise AdminError("The credential output already exists; choose a new path or remove it first.")
    token = _read_client_token(Path(args.secrets_dir))
    _write_text(output, token + "\n", overwrite=False, mode=0o600)
    print("Wrote the client credential to the requested file with mode 0600.")


def show_models(args: argparse.Namespace) -> None:
    token = _read_client_token(Path(args.secrets_dir))
    status, value = _http_json(
        "GET", f"{args.base_url.rstrip('/')}/v1/models", token=token
    )
    if status != 200:
        raise AdminError(f"Model list returned HTTP {status}; check the API credential and health.")
    models, defaults = value.get("models"), value.get("defaults")
    if (not isinstance(models, list) or not isinstance(defaults, dict)
            or not all(name in defaults for name in ("widget", "report"))):
        raise AdminError("The API returned an invalid model list.")
    public_models = []
    for model in models:
        if not isinstance(model, dict) or not all(
            isinstance(model.get(name), str) for name in ("id", "provider", "model")
        ):
            raise AdminError("The API returned an invalid model entry.")
        public_models.append({name: model[name] for name in ("id", "provider", "model")})
    if any(defaults.get(name) is not None and not isinstance(defaults[name], str)
           for name in ("widget", "report")):
        raise AdminError("The API returned invalid default models.")
    print(json.dumps({
        "models": public_models,
        "defaults": {name: defaults.get(name) for name in ("widget", "report")},
    }, ensure_ascii=False, indent=2))


def _canonical_hash(value: Any) -> str:
    encoded = json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    ).encode()
    return hashlib.sha256(encoded).hexdigest()


def _health(base_url: str) -> dict[str, Any]:
    status, value = _http_json("GET", f"{base_url}/health")
    if status != 200 or value.get("status") != "ok":
        raise AdminError("Health check failed. Run './littlepress logs'.")
    return value


def _wait_for_terminal(base_url: str, status_url: str, token: str) -> dict[str, Any]:
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        status, value = _http_json("GET", base_url + status_url, token=token)
        if status != 200:
            raise AdminError(f"Run status returned HTTP {status}.")
        if value.get("status") in {"completed", "failed", "cancelled"}:
            return value
        time.sleep(0.2)
    raise AdminError("Offline generation did not finish within 60 seconds.")


def _generate(
    base_url: str, token: str, product: str, example_path: Path
) -> dict[str, Any]:
    request_body = _load_json(example_path, f"the {product} example")
    suffix = secrets.token_hex(8)
    request_body["request_id"] = f"onprem-check-{product}-{suffix}"
    status, operation = _http_json(
        "POST",
        f"{base_url}/v1/{product}-generations?engine=offline",
        token=token,
        payload=request_body,
        headers={
            "Idempotency-Key": request_body["request_id"],
            "Prefer": "respond-async",
        },
    )
    if status != 202:
        code = operation.get("error", {}).get("code", "unknown")
        raise AdminError(f"Offline {product} creation returned HTTP {status} ({code}).")
    status_url = operation.get("status_url")
    if not isinstance(status_url, str) or not status_url.startswith("/v1/"):
        raise AdminError(f"Offline {product} creation returned no safe status_url.")
    final = _wait_for_terminal(base_url, status_url, token)
    if final.get("status") != "completed":
        code = final.get("error", {}).get("code", "unknown")
        raise AdminError(f"Offline {product} ended as {final.get('status')} ({code}).")
    payload = final.get("artifact") if product == "widget" else {
        "report": final.get("report"),
        "answer": final.get("answer"),
    }
    if payload is None or (product == "report" and final.get("report") is None):
        raise AdminError(f"Offline {product} completed without its final payload.")
    return {
        "run_id": final["run_id"],
        "status_url": status_url,
        "usage": final.get("usage"),
        "payload_sha256": _canonical_hash(payload),
    }


def check(args: argparse.Namespace) -> None:
    base_url = args.base_url.rstrip("/")
    health = _health(base_url)
    print("[1/5] Health passed.")
    token = _read_client_token(Path(args.secrets_dir))
    unauthorized, _ = _http_json(
        "POST", f"{base_url}/v1/widget-generations?engine=offline", payload={}
    )
    if unauthorized != 401:
        raise AdminError(f"Unauthenticated generation returned HTTP {unauthorized}, expected 401.")
    print("[2/5] Unauthenticated generation returned the expected HTTP 401.")
    examples = Path(args.examples_dir)
    widget = _generate(base_url, token, "widget", examples / "widget.json")
    print("[3/5] Offline Widget reached completed.")
    report = _generate(base_url, token, "report", examples / "report.json")
    print("[4/5] Offline Report reached completed.")
    result = {
        "schema_version": 1,
        "checked_at": datetime.now(UTC).isoformat(),
        "workflow_version": health.get("workflow_version"),
        "widget": widget,
        "report": report,
    }
    _write_text(
        Path(args.result),
        json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
        overwrite=True,
    )
    print("[5/5] The non-sensitive check result was saved.")


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(description=__doc__)
    commands = root.add_subparsers(dest="command", required=True)

    init = commands.add_parser("init-secrets")
    init.add_argument("--secrets-dir", required=True)
    init.set_defaults(handler=init_secrets)

    recovery = commands.add_parser("recover-token")
    recovery.add_argument("--secrets-dir", required=True)
    recovery.set_defaults(handler=recover_token)

    show = commands.add_parser("models")
    show.add_argument("--base-url", required=True)
    show.add_argument("--secrets-dir", required=True)
    show.set_defaults(handler=show_models)

    export = commands.add_parser("export-credential")
    export.add_argument("--secrets-dir", required=True)
    export.add_argument("--output", required=True)
    export.set_defaults(handler=export_credential)

    manifest = commands.add_parser("validate-manifest")
    manifest.add_argument("--manifest", required=True)
    manifest.add_argument("--api-tag", required=True)
    manifest.add_argument("--api-id", required=True)
    manifest.add_argument("--api-platform", required=True)
    manifest.set_defaults(handler=validate_manifest)

    command = commands.add_parser("check")
    command.add_argument("--base-url", required=True)
    command.add_argument("--secrets-dir", required=True)
    command.add_argument("--result", required=True)
    command.add_argument("--examples-dir", required=True)
    command.set_defaults(handler=check)
    return root


def main() -> int:
    try:
        args = parser().parse_args()
        args.handler(args)
    except AdminError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
