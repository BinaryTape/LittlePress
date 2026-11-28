from __future__ import annotations

import argparse
import importlib.util
import json
from pathlib import Path
import sys
from types import ModuleType
from typing import Any

import pytest


ADMIN_PATH = Path(__file__).parents[1] / "bundle" / "admin.py"
sys.dont_write_bytecode = True


def load_admin() -> ModuleType:
    spec = importlib.util.spec_from_file_location("littlepress_onprem_admin", ADMIN_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_init_creates_the_token_and_key_placeholders_once_with_required_modes(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    admin = load_admin()
    directory = tmp_path / "secrets"
    args = argparse.Namespace(secrets_dir=str(directory))

    admin.init_secrets(args)
    token = (directory / "LITTLEPRESS_TOKEN").read_text(encoding="utf-8")
    admin.init_secrets(args)

    assert (directory.stat().st_mode & 0o777) == 0o700
    assert all((path.stat().st_mode & 0o777) == 0o644 for path in directory.iterdir())
    assert sorted(path.name for path in directory.iterdir()) == ["LITTLEPRESS_MODEL_API_KEY", "LITTLEPRESS_TOKEN"]
    assert (directory / "LITTLEPRESS_TOKEN").read_text(encoding="utf-8") == token
    assert len(token.strip()) >= 32
    assert token.strip() not in capsys.readouterr().out


def test_recover_token_replaces_a_target_that_cannot_be_inspected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    admin = load_admin()
    directory = tmp_path / "secrets"
    directory.mkdir()
    target = directory / "LITTLEPRESS_TOKEN"
    target.write_text("unreadable old token", encoding="utf-8")
    original_exists = Path.exists

    def guarded_exists(path: Path) -> bool:
        if path == target:
            raise PermissionError("simulated unreadable bind-mounted secret")
        return original_exists(path)

    monkeypatch.setattr(Path, "exists", guarded_exists)
    admin.recover_token(argparse.Namespace(secrets_dir=str(directory)))

    value = target.read_text(encoding="utf-8").strip()
    assert value != "unreadable old token" and len(value) >= 32
    assert value not in capsys.readouterr().out


def test_models_prints_only_public_fields_from_the_running_api(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    admin = load_admin()
    directory = tmp_path / "secrets"
    directory.mkdir()
    (directory / "LITTLEPRESS_TOKEN").write_text("client-secret\n")

    def models(method: str, url: str, *, token: str) -> tuple[int, dict[str, Any]]:
        assert (method, url, token) == ("GET", "http://api.test/v1/models", "client-secret")
        return 200, {
            "models": [{"id": "gemini/a/b", "provider": "gemini", "model": "a/b",
                        "api_key": "must-not-print"}],
            "defaults": {"widget": "gemini/a/b", "report": "gemini/a/b"},
            "secret": "must-not-print",
        }

    monkeypatch.setattr(admin, "_http_json", models)
    admin.show_models(argparse.Namespace(base_url="http://api.test/", secrets_dir=str(directory)))
    output = capsys.readouterr().out
    assert "must-not-print" not in output and "client-secret" not in output
    assert json.loads(output)["models"] == [
        {"id": "gemini/a/b", "provider": "gemini", "model": "a/b"}
    ]


def test_export_credential_writes_a_private_file_without_printing_the_token(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    admin = load_admin()
    secrets_dir = tmp_path / "secrets"
    secrets_dir.mkdir()
    token = "lp_live_export-only-to-file"
    (secrets_dir / "LITTLEPRESS_TOKEN").write_text(token + "\n", encoding="utf-8")
    output = tmp_path / "client.token"

    admin.export_credential(
        argparse.Namespace(secrets_dir=str(secrets_dir), output=str(output))
    )

    assert output.read_text(encoding="utf-8") == token + "\n"
    assert (output.stat().st_mode & 0o777) == 0o600
    assert token not in capsys.readouterr().out


API_CONFIG = "sha256:" + "a" * 64
API_MANIFEST = "sha256:" + "b" * 64


def _write_manifest(tmp_path: Path, **api_overrides: object) -> Path:
    manifest = {
        "schema_version": 2,
        "version": "2026.11.22",
        "source_commit": "abc123",
        "platform": "linux/amd64",
        "images": {
            "api": {"tag": "littlepress-api:abc123", "id": API_CONFIG, "manifest_digest": API_MANIFEST}
            | api_overrides,
        },
    }
    path = tmp_path / "manifest.json"
    path.write_text(json.dumps(manifest), encoding="utf-8")
    return path


def _manifest_args(path: Path, api_id: str) -> argparse.Namespace:
    return argparse.Namespace(
        manifest=str(path),
        api_tag="littlepress-api:abc123",
        api_id=api_id,
        api_platform="linux/amd64",
    )


def test_manifest_validation_checks_the_loaded_identity_and_platform(tmp_path: Path) -> None:
    admin = load_admin()
    args = _manifest_args(_write_manifest(tmp_path), API_CONFIG)

    admin.validate_manifest(args)
    args.api_platform = "linux/arm64"
    with pytest.raises(admin.AdminError, match="linux/amd64"):
        admin.validate_manifest(args)


@pytest.mark.parametrize(
    "api_id", [API_CONFIG, API_MANIFEST], ids=["classic-store", "containerd-store"]
)
def test_manifest_validation_accepts_the_identity_either_image_store_reports(
    tmp_path: Path, api_id: str
) -> None:
    # Docker's classic store reports the config digest; its containerd store, the default on new
    # Docker 29 installs, reports the manifest digest of the same loaded archive.
    admin = load_admin()
    admin.validate_manifest(_manifest_args(_write_manifest(tmp_path), api_id))


def test_manifest_validation_refuses_an_image_that_is_neither_identity(tmp_path: Path) -> None:
    admin = load_admin()
    args = _manifest_args(_write_manifest(tmp_path), "sha256:" + "e" * 64)
    with pytest.raises(admin.AdminError, match="api image identity does not match"):
        admin.validate_manifest(args)


@pytest.mark.parametrize("broken", [{"manifest_digest": None}, {"manifest_digest": "sha256:short"}])
def test_manifest_validation_needs_both_recorded_identities(tmp_path: Path, broken: dict[str, object]) -> None:
    admin = load_admin()
    args = _manifest_args(_write_manifest(tmp_path, **broken), API_CONFIG)
    with pytest.raises(admin.AdminError, match="needs both id and manifest_digest"):
        admin.validate_manifest(args)


def test_a_manifest_that_still_lists_postgres_is_refused(tmp_path: Path) -> None:
    admin = load_admin()
    path = _write_manifest(tmp_path)
    manifest = json.loads(path.read_text())
    manifest["images"]["postgres"] = {"tag": "littlepress-postgres:16"}
    path.write_text(json.dumps(manifest))
    with pytest.raises(admin.AdminError, match="exactly the API image"):
        admin.validate_manifest(_manifest_args(path, API_CONFIG))


def test_check_saves_only_non_sensitive_results(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    admin = load_admin()
    secret = "lp_live_secret-that-must-not-leak"
    secrets_dir = tmp_path / "secrets"
    secrets_dir.mkdir()
    (secrets_dir / "LITTLEPRESS_TOKEN").write_text(secret + "\n", encoding="utf-8")
    examples = tmp_path / "examples"
    examples.mkdir()
    (examples / "widget.json").write_text(
        json.dumps({"request_id": "template", "private": "widget customer data"}),
        encoding="utf-8",
    )
    (examples / "report.json").write_text(
        json.dumps({"request_id": "template", "private": "report customer data"}),
        encoding="utf-8",
    )
    states: dict[str, dict[str, Any]] = {}

    def fake_http(
        method: str,
        url: str,
        *,
        token: str | None = None,
        payload: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
        timeout: float = 10,
    ) -> tuple[int, dict[str, Any]]:
        del timeout
        if url.endswith("/health"):
            return 200, {"status": "ok", "workflow_version": "test"}
        if method == "POST" and token is None:
            return 401, {"error": {"code": "invalid_credential"}}
        if method == "POST":
            assert token == secret and payload is not None and headers is not None
            product = "widget" if "widget-generations" in url else "report"
            status_url = f"/v1/{product}-generations/run.{product}"
            final: dict[str, Any] = {
                "run_id": f"run.{product}",
                "status": "completed",
                "usage": {"input_tokens": 0, "output_tokens": 0, "model_calls": 0},
            }
            if product == "widget":
                final["artifact"] = {"messages": [{"example": 1}]}
            else:
                final.update(report={"body": {"messages": []}}, answer="Example answer")
            states[status_url] = final
            return 202, {"status_url": status_url}
        path = url.removeprefix("http://127.0.0.1:8080")
        return 200, states[path]

    monkeypatch.setattr(admin, "_http_json", fake_http)
    result_path = tmp_path / "checks" / "result.json"
    admin.check(
        argparse.Namespace(
            base_url="http://127.0.0.1:8080",
            secrets_dir=str(secrets_dir),
            examples_dir=str(examples),
            result=str(result_path),
        )
    )

    result_text = result_path.read_text(encoding="utf-8")
    assert secret not in result_text
    assert "customer data" not in result_text
    result = json.loads(result_text)
    assert result["widget"]["run_id"] == "run.widget"
    assert result["report"]["run_id"] == "run.report"
    assert len(result["widget"]["payload_sha256"]) == 64
    assert "aggregate_usage_sha256" not in result
    assert capsys.readouterr().out.splitlines() == [
        "[1/5] Health passed.",
        "[2/5] Unauthenticated generation returned the expected HTTP 401.",
        "[3/5] Offline Widget reached completed.",
        "[4/5] Offline Report reached completed.",
        "[5/5] The non-sensitive check result was saved.",
    ]
