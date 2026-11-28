"""`LITTLEPRESS_TOKEN`: configured, or generated once and kept for this machine, loopback only."""

from __future__ import annotations

import logging
from pathlib import Path
import stat

import pytest
from fastapi.testclient import TestClient

from littlepress_api import server
from littlepress_api.core.config import Settings
from littlepress_api.core.token import is_loopback, resolve_token
from littlepress_api.main import create_app


def test_the_environment_variable_and_a_secret_file_both_set_it(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("LITTLEPRESS_TOKEN", "from-the-environment-0001")
    assert Settings().token == "from-the-environment-0001"
    monkeypatch.delenv("LITTLEPRESS_TOKEN")
    (tmp_path / "LITTLEPRESS_TOKEN").write_text("from-a-secret-file-0001\n")
    monkeypatch.setenv("LITTLEPRESS_SECRETS_DIR", str(tmp_path))
    assert Settings().token == "from-a-secret-file-0001"
    # The CLOUD-prefixed spelling is not this setting.
    monkeypatch.delenv("LITTLEPRESS_SECRETS_DIR")
    monkeypatch.setenv("LITTLEPRESS_CLOUD_TOKEN", "the-wrong-name-00001")
    assert Settings().token is None


def test_an_unset_token_is_generated_once_kept_private_and_reused(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    settings = Settings(data_dir=tmp_path / "data")
    with caplog.at_level(logging.INFO, logger="littlepress_api"):
        first = resolve_token(settings)
    path = tmp_path / "data" / "token"
    assert first.path == path and not first.explicit
    assert path.read_text().strip() == first.value and len(first.value) >= 32
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    # One line that says where it is, and never the token itself.
    lines = [record.getMessage() for record in caplog.records if "token" in record.getMessage()]
    assert len(lines) == 1 and str(path) in lines[0] and first.value not in caplog.text

    second = resolve_token(settings)
    assert second.value == first.value, "a restart keeps the same token for local processes"


def test_a_kept_token_too_short_to_trust_stops_the_start(tmp_path: Path) -> None:
    (tmp_path / "token").write_text("short\n")
    with pytest.raises(RuntimeError, match="shorter than 16"):
        resolve_token(Settings(data_dir=tmp_path))


def test_the_generated_token_guards_the_app(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path))
    token = (tmp_path / "token").read_text().strip()
    with TestClient(app, base_url="http://127.0.0.1") as client:
        assert client.get("/v1/catalogs").status_code == 401
        assert client.get("/v1/catalogs", headers={"Authorization": f"Bearer {token}"}).status_code == 200


def test_a_generated_token_serves_this_machine_only_however_the_server_was_started(
    tmp_path: Path,
) -> None:
    # `uvicorn --factory … --host 0.0.0.0` skips server.py's start-up refusal; requests that
    # arrive on another address are refused anyway, with the right token or without.
    app = create_app(Settings(data_dir=tmp_path))
    token = (tmp_path / "token").read_text().strip()
    with TestClient(app, base_url="http://192.168.1.20") as client:
        refused = client.get("/v1/catalogs", headers={"Authorization": f"Bearer {token}"})
        assert refused.status_code == 403
        assert refused.json()["error"]["details"][0]["code"] == "token_not_configured"
        assert client.get("/health").status_code == 200
    explicit = create_app(Settings(token="configured-token-0001", data_dir=tmp_path))
    with TestClient(explicit, base_url="http://192.168.1.20") as client:
        allowed = client.get("/v1/catalogs", headers={"Authorization": "Bearer configured-token-0001"})
        assert allowed.status_code == 200


def test_run_retention_is_configurable(tmp_path: Path) -> None:
    settings = Settings(
        token="configured-token-0001",
        data_dir=tmp_path,
        run_retention_count=10,
        run_retention_hours=2,
    )
    app = create_app(settings)
    repository = app.state.generation_repository
    assert repository._max_runs == 10
    assert repository._finished_ttl.total_seconds() == 2 * 3600


def test_a_configured_token_writes_no_file(tmp_path: Path) -> None:
    resolved = resolve_token(Settings(token="configured-token-0001", data_dir=tmp_path))
    assert resolved.explicit and resolved.value == "configured-token-0001"
    assert not (tmp_path / "token").exists()


@pytest.mark.parametrize(
    ("host", "loopback"),
    [
        ("127.0.0.1", True),
        ("127.0.0.2", True),
        ("::1", True),
        ("[::1]", True),
        ("localhost", True),
        ("0.0.0.0", False),
        ("::", False),
        ("192.168.1.20", False),
        ("studio.example.com", False),
    ],
)
def test_loopback_addresses(host: str, loopback: bool) -> None:
    assert is_loopback(host) is loopback


def _run_without_serving(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, object]]:
    started: list[dict[str, object]] = []

    class _Server:
        def __init__(self, config: dict[str, object]) -> None:
            self.config = config

        def run(self) -> None:
            started.append(self.config)

    monkeypatch.setattr(server, "build_server", lambda app, **config: _Server(config))
    return started


def test_the_server_listens_on_loopback_by_default(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("LITTLEPRESS_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("LITTLEPRESS_HOST", raising=False)
    started = _run_without_serving(monkeypatch)
    server.run()
    assert started[0]["host"] == "127.0.0.1"


@pytest.mark.parametrize("host", ["0.0.0.0", "192.168.1.20"])
def test_an_open_address_needs_an_explicit_token(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, host: str
) -> None:
    monkeypatch.setenv("LITTLEPRESS_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("LITTLEPRESS_HOST", host)
    started = _run_without_serving(monkeypatch)
    with pytest.raises(SystemExit, match="LITTLEPRESS_TOKEN is not set"):
        server.run()
    assert started == []
    assert not (tmp_path / "token").exists(), "refused before generating anything"

    monkeypatch.setenv("LITTLEPRESS_TOKEN", "a-token-chosen-on-purpose-0001")
    server.run()
    assert started[0]["host"] == host


def test_an_app_with_a_generated_token_is_refused_on_an_open_address(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    started = _run_without_serving(monkeypatch)
    app = create_app(Settings(data_dir=tmp_path))
    with pytest.raises(SystemExit, match="LITTLEPRESS_TOKEN is not set"):
        server.run(app, host="0.0.0.0")
    assert started == []
