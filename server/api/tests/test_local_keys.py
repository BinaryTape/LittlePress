"""Local endpoint management (`LITTLEPRESS_LOCAL_KEY_MANAGEMENT`): list, save, select, follow `.env`."""

from __future__ import annotations

import json
import os
from pathlib import Path
import stat
from typing import Any, cast

from fastapi.testclient import TestClient
import pytest

from littlepress_api.core.config import Settings
from littlepress_api.main import create_app
from littlepress_generation import InferenceSettings, KeyProbeResult

TOKEN = "lp_test_local_keys_00001"
AUTH = {"Authorization": f"Bearer {TOKEN}"}
KEY_NAMES = (
    "LITTLEPRESS_MODEL_BASE_URL", "LITTLEPRESS_MODEL",
    "LITTLEPRESS_REPORT_MODEL", "LITTLEPRESS_MODEL_REASONING_EFFORT",
    "LITTLEPRESS_REPORT_REASONING_EFFORT", "LITTLEPRESS_MODEL_API_KEY",
)
ENV_ENDPOINT = (
    "LITTLEPRESS_MODEL_BASE_URL=https://gateway.example/v1\n"
    "LITTLEPRESS_MODEL=widget-model\n"
    "LITTLEPRESS_REPORT_MODEL=report-model\n"
    "LITTLEPRESS_MODEL_API_KEY=env-endpoint-key-1234\n"
)
SAVED = {"base_url": "https://saved.example/v1", "model": "saved-model"}


@pytest.fixture()
def env_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    for name in KEY_NAMES:
        monkeypatch.delenv(name, raising=False)
    path = tmp_path / ".env"
    path.write_text(ENV_ENDPOINT, encoding="utf-8")
    # Or the developer's real `.env` would leak into the settings.
    monkeypatch.setitem(InferenceSettings.model_config, "env_file", (path,))
    return path


def _client(tmp_path: Path) -> TestClient:
    settings = Settings(token=TOKEN, data_dir=tmp_path / "data", local_key_management=True)
    return TestClient(create_app(settings))


def _entries(body: dict[str, Any]) -> list[dict[str, Any]]:
    return next(item["keys"] for item in body["providers"] if item["provider"] == "model")


def _touch(path: Path, stamp: int) -> None:
    os.utime(path, ns=(stamp, stamp))  # a different mtime, even on a coarse clock


def _save(client: TestClient, endpoint: dict[str, Any] = SAVED, value: str = "saved-endpoint-key-9999") -> Any:
    return client.post("/internal/local-keys", headers=AUTH, json={"provider": "model", "value": value, "endpoint": endpoint})


def _stub_probe(monkeypatch: pytest.MonkeyPatch, result: KeyProbeResult) -> list[str | None]:
    """Answer every probe with `result`; returns the base URLs asked."""
    asked: list[str | None] = []

    def probe(provider: str, value: str, *, settings: InferenceSettings, **_: object) -> KeyProbeResult:
        asked.append(settings.base_url)
        return result

    monkeypatch.setattr("littlepress_api.local_keys.manager.probe_provider_key", probe)
    return asked


def test_the_env_endpoint_is_listed_read_only_and_its_key_never_returned(env_file: Path, tmp_path: Path) -> None:
    with _client(tmp_path) as client:
        body = client.get("/internal/local-keys", headers=AUTH).json()
        models = client.get("/v1/models", headers=AUTH).json()
        removed = client.delete("/internal/local-keys/env-model", headers=AUTH)

    assert [item["provider"] for item in body["providers"]] == ["model"]
    [entry] = _entries(body)
    assert (entry["id"], entry["origin"], entry["hint"], entry["selected"]) == ("env-model", "env_file", "1234", True)
    assert entry["endpoint"] == {
        "base_url": "https://gateway.example/v1", "model": "widget-model",
        "report_model": "report-model", "reasoning_effort": None,
    }
    assert "env-endpoint-key-1234" not in json.dumps(body)
    assert body["endpoint"] == {"model_count": 2, "source": "environment", "models": ["widget-model", "report-model"]}
    assert models["defaults"] == {"widget": "widget-model", "report": "report-model"}
    assert removed.status_code == 404


def test_a_saved_endpoint_runs_whole_and_is_stored_privately(env_file: Path, tmp_path: Path) -> None:
    with _client(tmp_path) as client:
        added = _save(client).json()
        settings = cast(Any, client.app).state.local_keys.settings
        models = client.get("/v1/models", headers=AUTH).json()
        selected = client.get("/internal/local-keys/selected", headers=AUTH).json()

    assert [entry["selected"] for entry in _entries(added)] == [False, True]
    assert _entries(added)[1]["endpoint"] == {**SAVED, "report_model": None, "reasoning_effort": None}
    assert "saved-endpoint-key-9999" not in json.dumps(added)
    # Nothing of the .env endpoint is mixed in: its Report model stays behind.
    assert (settings.base_url, settings.model, settings.report_model) == ("https://saved.example/v1", "saved-model", None)
    assert settings.api_key.get_secret_value() == "saved-endpoint-key-9999"
    assert [model["id"] for model in models["models"]] == ["saved-model"]
    assert selected == {
        "revision": selected["revision"],
        "endpoint": {
            "base_url": "https://saved.example/v1", "model": "saved-model",
            "api_key": "saved-endpoint-key-9999", "reasoning_effort": None,
        },
    }
    assert stat.S_IMODE(os.stat(tmp_path / "data" / "provider-keys.json").st_mode) == 0o600


def test_with_an_empty_env_a_saved_keyless_endpoint_makes_generation_live(env_file: Path, tmp_path: Path) -> None:
    env_file.write_text("", encoding="utf-8")
    _touch(env_file, 6)
    with _client(tmp_path) as client:
        before = client.get("/v1/models", headers=AUTH).json()
        _save(client, {"base_url": "http://127.0.0.1:1234/v1", "model": "local"}, value="")
        after = client.get("/v1/models", headers=AUTH).json()
        live = cast(Any, client.app).state.generations.generator is not None
        settings = cast(Any, client.app).state.local_keys.settings

    assert before["models"] == []
    assert [model["id"] for model in after["models"]] == ["local"]
    assert live is True
    assert settings.api_key is None


def test_the_last_selection_wins_and_env_can_be_picked_again(env_file: Path, tmp_path: Path) -> None:
    with _client(tmp_path) as client:
        saved = _entries(_save(client).json())[1]
        back = client.put("/internal/local-keys/model/selected", headers=AUTH, json={"id": "env-model"}).json()
        env_settings = cast(Any, client.app).state.local_keys.settings
        again = client.put("/internal/local-keys/model/selected", headers=AUTH, json={"id": saved["id"]}).json()
        missing = client.put("/internal/local-keys/model/selected", headers=AUTH, json={"id": "key-nope"})
        removed = client.delete(f"/internal/local-keys/{saved['id']}", headers=AUTH).json()

    assert back["endpoint"]["source"] == "environment"
    assert (env_settings.base_url, env_settings.model) == ("https://gateway.example/v1", "widget-model")
    assert again["endpoint"]["source"] == "selected"
    assert missing.status_code == 404
    assert [entry["id"] for entry in _entries(removed)] == ["env-model"]


def test_a_changed_env_file_updates_the_endpoint_without_a_restart(env_file: Path, tmp_path: Path) -> None:
    with _client(tmp_path) as client:
        before = client.get("/internal/local-keys", headers=AUTH).json()
        env_file.write_text(
            "LITTLEPRESS_MODEL_BASE_URL=https://gateway.example/v1\nLITTLEPRESS_MODEL=widget-model-b\n"
            "LITTLEPRESS_MODEL_REASONING_EFFORT=high\n",
            encoding="utf-8",
        )
        _touch(env_file, 2)
        after = client.get("/internal/local-keys", headers=AUTH).json()
        service = cast(Any, client.app).state.generations
        settings = cast(Any, client.app).state.local_keys.settings

    assert after["revision"] > before["revision"]
    assert after["endpoint"]["models"] == ["widget-model-b"]
    assert (service.live_model_ids["widget"], service.generator is not None) == ("widget-model-b", True)
    assert settings.reasoning_effort == "high"


def test_bad_input_is_refused(env_file: Path, tmp_path: Path) -> None:
    with _client(tmp_path) as client:
        missing = client.post("/internal/local-keys", headers=AUTH, json={"provider": "model", "value": "endpoint-key-9999"})
        bad_url = _save(client, {"base_url": "ftp://nope", "model": "m"})
        bad_key = _save(client, value="has space in it")
        other = client.post("/internal/local-keys", headers=AUTH, json={"provider": "gemini", "value": "gemini-key-12345"})
        listing = client.get("/internal/local-keys", headers=AUTH).json()

    assert (missing.status_code, bad_url.status_code, bad_key.status_code, other.status_code) == (422, 422, 422, 422)
    assert "This endpoint cannot be used" in bad_url.text
    assert [entry["id"] for entry in _entries(listing)] == ["env-model"]


def test_routes_are_absent_unless_enabled(env_file: Path, tmp_path: Path) -> None:
    with TestClient(create_app(Settings(token=TOKEN, data_dir=tmp_path))) as client:
        assert client.get("/internal/local-keys", headers=AUTH).status_code == 404


def test_a_listed_endpoint_is_tested_once_and_the_listing_keeps_the_answer(
    env_file: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked = _stub_probe(monkeypatch, KeyProbeResult("ok", 42, None))
    with _client(tmp_path) as client:
        tested = client.post("/internal/local-keys/test", headers=AUTH, json={"provider": "model", "id": "env-model"})
        listing = client.get("/internal/local-keys", headers=AUTH).json()

    assert tested.status_code == 200
    probe = tested.json()["probe"]
    assert probe == {"status": "ok", "model_count": 42, "message": None, "checked_at": probe["checked_at"]}
    assert asked == ["https://gateway.example/v1"]
    assert _entries(listing)[0]["health"]["status"] == "ok"


def test_a_pasted_endpoint_is_asked_where_it_is_without_being_saved(
    env_file: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked = _stub_probe(monkeypatch, KeyProbeResult("rejected", None, "Incorrect API key"))
    with _client(tmp_path) as client:
        tested = client.post(
            "/internal/local-keys/test", headers=AUTH,
            json={"provider": "model", "value": "pasted-key-12345678", "endpoint": SAVED},
        )
        listing = client.get("/internal/local-keys", headers=AUTH).json()

    assert tested.json()["probe"]["status"] == "rejected"
    assert asked == ["https://saved.example/v1"]
    assert [entry["id"] for entry in _entries(listing)] == ["env-model"]


def test_a_rotated_env_key_starts_out_unchecked(
    env_file: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _stub_probe(monkeypatch, KeyProbeResult("ok", 3, None))
    with _client(tmp_path) as client:
        client.post("/internal/local-keys/test", headers=AUTH, json={"provider": "model", "id": "env-model"})
        env_file.write_text(ENV_ENDPOINT.replace("1234", "5678"), encoding="utf-8")
        _touch(env_file, 3)
        listing = client.get("/internal/local-keys", headers=AUTH).json()

    [entry] = _entries(listing)
    assert (entry["hint"], entry["health"]) == ("5678", None)


def test_a_half_edited_env_keeps_the_previous_endpoint(env_file: Path, tmp_path: Path) -> None:
    with _client(tmp_path) as client:
        before = client.get("/internal/local-keys/selected", headers=AUTH).json()
        # The model without its base URL fails the endpoint check.
        env_file.write_text("LITTLEPRESS_MODEL=widget-model\n", encoding="utf-8")
        _touch(env_file, 4)
        listing = client.get("/internal/local-keys", headers=AUTH).json()
        after = client.get("/internal/local-keys/selected", headers=AUTH).json()

    assert "LITTLEPRESS_MODEL_BASE_URL" in listing["error"]
    assert listing["endpoint"]["models"] == ["widget-model", "report-model"]
    assert after["endpoint"] == before["endpoint"]


def test_a_corrupt_key_file_keeps_the_saved_endpoints_and_refuses_writes(env_file: Path, tmp_path: Path) -> None:
    store = tmp_path / "data" / "provider-keys.json"
    with _client(tmp_path) as client:
        _save(client)
        good = store.read_text(encoding="utf-8")
        store.write_text(good[:-5], encoding="utf-8")
        _touch(store, 5)
        listing = client.get("/internal/local-keys", headers=AUTH).json()
        refused = _save(client, {"base_url": "https://other.example/v1", "model": "m"})
        selected = client.get("/internal/local-keys/selected", headers=AUTH).json()

    assert "provider-keys.json" in listing["error"]
    assert len(_entries(listing)) == 2
    assert selected["endpoint"]["base_url"] == "https://saved.example/v1"
    assert refused.status_code == 409
    # Left exactly as the developer broke it, for them to fix.
    assert store.read_text(encoding="utf-8") == good[:-5]


def test_a_failing_listener_neither_undoes_the_change_nor_stops_the_others(
    env_file: Path, tmp_path: Path
) -> None:
    with _client(tmp_path) as client:
        manager = cast(Any, client.app).state.local_keys
        seen: list[str | None] = []

        def broken(_settings: InferenceSettings | None, _models: tuple[str, ...]) -> None:
            raise RuntimeError("generator constructor failed")

        manager.on_change(broken)
        manager.on_change(lambda settings, _models: seen.append(settings.model if settings else None))
        saved = _save(client)
        models = client.get("/v1/models", headers=AUTH).json()

    assert saved.status_code == 201
    assert seen == ["saved-model"]
    assert [model["id"] for model in models["models"]] == ["saved-model"]



def test_a_restarted_server_never_reuses_a_revision_a_client_already_applied(
    env_file: Path, tmp_path: Path
) -> None:
    # Each process loads once and saves once, so a per-process counter would give both the
    # same revision for different endpoints, and Aegis would keep the first one.
    with _client(tmp_path / "first") as client:
        _save(client)
        before = client.get("/internal/local-keys/selected", headers=AUTH).json()
    with _client(tmp_path / "second") as client:
        _save(client, {"base_url": "https://other.example/v1", "model": "other-model"})
        after = client.get("/internal/local-keys/selected", headers=AUTH).json()

    assert after["endpoint"]["base_url"] != before["endpoint"]["base_url"]
    assert after["revision"] != before["revision"]


def test_a_key_file_is_on_disk_before_it_replaces_the_old_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from littlepress_api.core import token

    calls: list[str] = []
    real_fsync, real_replace = os.fsync, os.replace

    def fsync(fd: int) -> None:
        calls.append("fsync")
        real_fsync(fd)

    def replace(source: Any, target: Any) -> None:
        calls.append("replace")
        real_replace(source, target)

    monkeypatch.setattr(os, "fsync", fsync)
    monkeypatch.setattr(os, "replace", replace)

    token.write_private(tmp_path / "provider-keys.json", "{}")

    assert calls == ["fsync", "replace"]


def test_aegis_programs_follow_the_selected_endpoint(env_file: Path, tmp_path: Path) -> None:
    settings = Settings(token=TOKEN, data_dir=tmp_path / "data", local_key_management=True, aegis_programs_enabled=True)
    app = create_app(settings)
    with TestClient(app) as client:
        assert app.state.aegis_programs.settings.model != "saved-model"
        assert _save(client).status_code == 201
        entry = next(item for item in _entries(client.get("/internal/local-keys", headers=AUTH).json()) if item["origin"] == "saved")
        client.put("/internal/local-keys/model/selected", headers=AUTH, json={"id": entry["id"]})
        writer = app.state.aegis_programs.settings
    assert (writer.base_url, writer.model) == (SAVED["base_url"], SAVED["model"])
    assert writer.api_key.get_secret_value() == "saved-endpoint-key-9999"
